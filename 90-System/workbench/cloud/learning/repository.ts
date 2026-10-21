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
  type Mastery,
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
    mode: z.enum(["mastery", "drill"]).optional(),
    guided: guidedSchema.optional(),
    answers: z
      .array(
        z
          .object({
            answerId: uuid,
            questionId: text,
            text: z.string().min(1).max(8000),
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
const masterySchema = z
  .object({
    ownerId: uuid,
    key: z.string().min(1).max(400),
    revision: uuid,
    materialVersionId: uuid,
    setId: uuid,
    questionId: text,
    mastery: z.enum(["未掌握", "模糊", "掌握"]),
    streak: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
    last: time,
    next: time,
    nextPrompt: z.string().min(1).max(4000),
    sessionId: uuid,
    answerId: uuid,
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
    mastery: z.array(masterySchema).max(20),
  })
  .strict();
type SessionRow = {
  owner_id: string;
  session_id: string;
  revision: string;
  state: string;
  created_at: string;
  updated_at: string;
  payload: string;
};
type MasteryRow = {
  owner_id: string;
  mastery_key: string;
  revision: string;
  session_id: string;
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
  mastery: readonly Mastery[];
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
function parsed<T>(schema: z.ZodType<T>, payload: string): T {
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
        (a.grade &&
          (a.grade.answerId !== a.answerId ||
            a.grade.questionId !== a.questionId)),
    ) ||
    (value.job &&
      (new Set(value.job.answerIds).size !== value.job.answerIds.length ||
        value.job.answerIds.some((id) => !answers.has(id)) ||
        value.job.validatedGrade?.items.some(
          (item) =>
            !value.job!.answerIds.includes(item.answerId) ||
            answers.get(item.answerId)?.questionId !== item.questionId,
        )))
  )
    throw unavailable();
}
function consistentMastery(value: Mastery, session: LearningSession) {
  if (
    value.ownerId !== session.ownerId ||
    value.sessionId !== session.sessionId ||
    value.materialVersionId !== session.source.selection.materialVersionId ||
    value.setId !== session.source.selection.setId ||
    !session.answers.some(
      (a) => a.answerId === value.answerId && a.questionId === value.questionId,
    )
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
          `SELECT s.owner_id,s.session_id,s.revision,s.state,s.created_at,s.updated_at,s.payload,
      m.mastery_key,m.revision AS mastery_revision,m.payload AS mastery_payload,
      json_extract(m.payload,'$.answerId') AS answerId
      FROM private_learning_mastery m JOIN private_learning_sessions s ON s.owner_id=m.owner_id AND s.session_id=m.session_id
      WHERE m.owner_id=? AND json_extract(m.payload,'$.mastery')!='掌握'
      AND COALESCE(json_extract(s.payload,'$.mode'),'mastery')='mastery'
      AND NOT EXISTS(SELECT 1 FROM private_learning_sessions done WHERE done.owner_id=m.owner_id
        AND json_extract(done.payload,'$.mode')='drill' AND json_extract(done.payload,'$.guided.state')='passed'
        AND json_extract(done.payload,'$.guided.basis.sessionId')=s.session_id
        AND json_extract(done.payload,'$.guided.basis.answerId')=json_extract(m.payload,'$.answerId'))
      ORDER BY s.updated_at DESC,s.session_id,m.mastery_key LIMIT 20`,
        )
        .bind(ownerId)
        .all<
          SessionRow & {
            mastery_key: string;
            mastery_revision: string;
            mastery_payload: string;
            answerId: string;
          }
        >(),
    );
    if (!rows.success) throw unavailable();
    return rows.results.map((row) => {
      if (row.owner_id !== ownerId || !uuid.safeParse(row.answerId).success)
        throw unavailable();
      const session = this.decodeSession(row);
      const mastery = this.decodeMastery({
        owner_id: row.owner_id,
        session_id: row.session_id,
        mastery_key: row.mastery_key,
        revision: row.mastery_revision,
        payload: row.mastery_payload,
      });
      consistentMastery(mastery, session);
      if (
        mastery.answerId !== row.answerId ||
        mastery.mastery === "掌握" ||
        session.mode === "drill"
      )
        throw unavailable();
      return { session, mastery, answerId: row.answerId };
    });
  }
  async followupBases(ownerId: string) {
    owner(ownerId);
    const result = await timeLearning("db_read", () =>
      this.db
        .prepare(
          `SELECT s.session_id AS sessionId,
      json_extract(m.payload,'$.answerId') AS answerId
      FROM private_learning_mastery m JOIN private_learning_sessions s
      ON s.owner_id=m.owner_id AND s.session_id=m.session_id
      WHERE m.owner_id=? AND json_extract(m.payload,'$.mastery')!='掌握'
      AND COALESCE(json_extract(s.payload,'$.mode'),'mastery')='mastery'
      AND NOT EXISTS(SELECT 1 FROM private_learning_sessions done WHERE done.owner_id=m.owner_id
        AND json_extract(done.payload,'$.mode')='drill' AND json_extract(done.payload,'$.guided.state')='passed'
        AND json_extract(done.payload,'$.guided.basis.sessionId')=s.session_id
        AND json_extract(done.payload,'$.guided.basis.answerId')=json_extract(m.payload,'$.answerId'))
      ORDER BY s.updated_at DESC,s.session_id,m.mastery_key LIMIT 20`,
        )
        .bind(ownerId)
        .all<{ sessionId: string; answerId: string }>(),
    );
    if (
      !result.success ||
      result.results.some(
        (basis) =>
          !uuid.safeParse(basis.sessionId).success ||
          !uuid.safeParse(basis.answerId).success,
      )
    )
      throw unavailable();
    return result.results;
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
  private decodeMastery(row: MasteryRow): Mastery {
    const value = parsed(masterySchema, row.payload);
    if (
      value.ownerId !== row.owner_id ||
      value.key !== row.mastery_key ||
      value.revision !== row.revision ||
      value.sessionId !== row.session_id
    )
      throw unavailable();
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
            "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
          )
          .bind(ownerId, sessionId)
          .first<SessionRow>(),
      );
      return row ? this.decodeSession(row) : null;
    } catch {
      throw unavailable();
    }
  }
  async history(
    ownerId: string,
    limit: number,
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
            "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions WHERE owner_id=? ORDER BY updated_at DESC,session_id LIMIT ?",
          )
          .bind(ownerId, limit)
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
  ): Promise<readonly LearningHistorySnapshot[]> {
    owner(ownerId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new LearningError("INVALID_INPUT");
    try {
      const result = await timeLearning("db_read", () =>
        this.db
          .prepare(
            "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions WHERE owner_id=? ORDER BY updated_at DESC,session_id LIMIT ?",
          )
          .bind(ownerId, limit)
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
          answeredQuestions: session.source.questions.filter((question) =>
            latest.get(question.questionId)?.text.trim(),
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
  async mastery(ownerId: string, key: string): Promise<Mastery | null> {
    owner(ownerId);
    if (!z.string().min(1).max(400).safeParse(key).success)
      throw new LearningError("INVALID_INPUT");
    try {
      const row = await timeLearning("db_read", () =>
        this.db
          .prepare(
            "SELECT owner_id,mastery_key,revision,session_id,payload FROM private_learning_mastery WHERE owner_id=? AND mastery_key=?",
          )
          .bind(ownerId, key)
          .first<MasteryRow>(),
      );
      return row ? this.decodeMastery(row) : null;
    } catch {
      throw unavailable();
    }
  }
  async masteryBatch(
    ownerId: string,
    keys: readonly string[],
  ): Promise<(Mastery | null)[]> {
    owner(ownerId);
    if (
      keys.length > 20 ||
      new Set(keys).size !== keys.length ||
      keys.some((key) => !z.string().min(1).max(400).safeParse(key).success)
    )
      throw new LearningError("INVALID_INPUT");
    if (!keys.length) return [];
    try {
      const result = await timeLearning("db_read", () =>
        this.db
          .prepare(
            `SELECT owner_id,mastery_key,revision,session_id,payload FROM private_learning_mastery WHERE owner_id=? AND mastery_key IN (${keys.map(() => "?").join(",")})`,
          )
          .bind(ownerId, ...keys)
          .all<MasteryRow>(),
      );
      if (!result.success) throw unavailable();
      const values = new Map<string, Mastery>();
      for (const row of result.results) {
        const value = this.decodeMastery(row);
        if (
          value.ownerId !== ownerId ||
          !keys.includes(value.key) ||
          values.has(value.key)
        )
          throw unavailable();
        values.set(value.key, value);
      }
      return keys.map((key) => values.get(key) ?? null);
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
        evidence.session.revision !== receipt.revision ||
        new Set(evidence.mastery.map((value) => value.key)).size !==
          evidence.mastery.length
      )
        throw unavailable();
      consistentSession(evidence.session);
      evidence.mastery.forEach((value) =>
        consistentMastery(value, evidence.session),
      );
      return { row, receipt, evidence };
    } catch {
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
    const currentMasteries = await this.masteryBatch(
      row.owner_id,
      evidence.mastery.map((value) => value.key),
    );
    for (const [index, value] of evidence.mastery.entries()) {
      const currentMastery = currentMasteries[index];
      if (!currentMastery) throw unavailable();
      if (currentMastery.revision === value.revision) {
        if (json(currentMastery) !== json(value)) throw unavailable();
      } else {
        if (exact) throw unavailable();
        const proof = await timeLearning("db_read", () =>
          this.db
            .prepare(
              "SELECT o.evidence FROM private_learning_operations o,json_each(o.evidence,'$.mastery') m WHERE o.owner_id=? AND o.session_id=? AND json_extract(m.value,'$.key')=? AND json_extract(m.value,'$.revision')=? LIMIT 1",
            )
            .bind(
              row.owner_id,
              currentMastery.sessionId,
              currentMastery.key,
              currentMastery.revision,
            )
            .first<{ evidence: string }>(),
        );
        const manifest = proof && parsed(evidenceSchema, proof.evidence);
        const snapshot = manifest?.mastery.find(
          (m) =>
            m.key === currentMastery.key &&
            m.revision === currentMastery.revision,
        );
        if (
          !manifest ||
          manifest.session.ownerId !== row.owner_id ||
          !snapshot ||
          json(snapshot) !== json(currentMastery)
        )
          throw unavailable();
      }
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
    } catch {
      throw unavailable();
    }
  }
  private validate(plan: CommitPlan): CommitPlan {
    owner(plan.ownerId);
    if (
      plan.session?.ownerId !== plan.ownerId ||
      plan.mastery?.some((m) => m.value?.ownerId !== plan.ownerId)
    )
      throw new LearningError("FORBIDDEN", 403);
    const session = sessionSchema.safeParse(plan.session);
    const mastery = z
      .array(
        z
          .object({ expectedRevision: text.nullable(), value: masterySchema })
          .strict(),
      )
      .max(20)
      .safeParse(plan.mastery);
    if (
      !session.success ||
      !mastery.success ||
      !text.safeParse(plan.route).success ||
      !uuid.safeParse(plan.operationId).success ||
      !sha256.safeParse(plan.requestHash).success ||
      !text.nullable().safeParse(plan.expectedRevision).success ||
      session.data.revision === plan.expectedRevision ||
      mastery.data.some((m) => m.value.revision === m.expectedRevision) ||
      new Set(mastery.data.map((m) => m.value.key)).size !== mastery.data.length
    )
      throw new LearningError("INVALID_INPUT");
    if (
      plan.expectedRevision === null &&
      (session.data.answers.length || session.data.job || mastery.data.length)
    )
      throw new LearningError("INVALID_INPUT");
    try {
      consistentSession(session.data);
      mastery.data.forEach((m) => consistentMastery(m.value, session.data));
    } catch {
      throw new LearningError("INVALID_INPUT");
    }
    return {
      ...plan,
      session: session.data,
      mastery: mastery.data,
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
      mastery: plan.mastery.map((m) => m.value),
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
    for (const m of plan.mastery) {
      const value = m.value,
        payload = json(value);
      statements.push(
        m.expectedRevision === null
          ? {
              sql: "INSERT INTO private_learning_mastery(owner_id,mastery_key,revision,session_id,payload) VALUES(?,?,?,?,?) ON CONFLICT(owner_id,mastery_key) DO NOTHING",
              bindings: [
                plan.ownerId,
                value.key,
                value.revision,
                value.sessionId,
                payload,
              ],
            }
          : {
              sql: "UPDATE private_learning_mastery SET revision=?,session_id=?,payload=? WHERE owner_id=? AND mastery_key=? AND revision=?",
              bindings: [
                value.revision,
                value.sessionId,
                payload,
                plan.ownerId,
                value.key,
                m.expectedRevision,
              ],
            },
        checkpoint(
          "changes()=1 AND EXISTS(SELECT 1 FROM private_learning_mastery WHERE owner_id=? AND mastery_key=? AND revision=? AND session_id=? AND payload=?)",
          [plan.ownerId, value.key, value.revision, session.sessionId, payload],
        ),
      );
    }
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
      const currentMasteries = await this.masteryBatch(
        plan.ownerId,
        plan.mastery.map((m) => m.value.key),
      );
      for (const [index, m] of plan.mastery.entries()) {
        const current = currentMasteries[index];
        if ((current?.revision ?? null) !== m.expectedRevision)
          throw new LearningError("REVISION_CONFLICT", 409);
      }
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
