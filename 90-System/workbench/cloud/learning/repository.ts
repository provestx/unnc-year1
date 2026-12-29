import { validGuidedVersions } from "../../lib/learning/guided-answers";
import { prepareReviewTaskCompletion } from "../site-tasks";
import { bytesHash, requestHash } from "../../lib/intake/primitives";
import {
  understandingContextSchema,
  understandingSummary,
} from "../../lib/learning/understanding";
import { ReviewPreferenceStore } from "./review-preferences";
import type { ReviewPreferencesRequest } from "../../lib/learning/review-preferences";
import { storedRecallModeSchema } from "../../lib/learning/legacy-mode";
import {
  learningAnswerCounts,
  learningHistoryStatus,
} from "../../lib/learning/history-status";
import { learningContinuation } from "../../lib/learning/continuation";
import { followupFeedback } from "../../lib/learning/followup-context";
import { timeLearning } from "./timing";
import { z } from "zod";
import { sha256, uuid } from "../../lib/stage2-contracts";
import {
  gradeSchema,
  followupCursorSchema,
  followupHistoryCursorSchema,
  guidedSchema,
  guidedDraftSchema,
  guidedSubmissionSchema,
  followupStateSchema,
  guidedBasisSchema,
  reviewLegacyProofSchema,
  LearningError,
  selectionSchema,
  learningQuestionSchema,
  type CommitPlan,
  type LearningRepository,
  type LearningHistorySnapshot,
  type LearningSession,
  type QuestionSetRef,
  type Receipt,
  type SqlCheck,
} from "../../lib/learning/domain";
import {
  dashboardAnswerFactSchema,
  parseReviewAfterDays,
  type DashboardAnswerFact,
} from "../../lib/learning/dashboard";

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
    guidedDraft: guidedDraftSchema.optional(),
    followupState: followupStateSchema.optional(),
    reviewBasis: guidedBasisSchema.optional(),
    reviewLegacyTask: reviewLegacyProofSchema.optional(),
    understanding: understandingContextSchema.optional(),
    answers: z
      .array(
        z
          .object({
            answerId: uuid,
            questionId: text,
            text: z.string().min(0).max(8000),
            kind: z.enum(["text", "dont_know"]).optional(),
            condition: z.enum(["unknown", "independent", "hinted"]).optional(),
            savedAt: time,
            grade: gradeSchema.shape.items.element.nullable(),
            guidedSubmission: guidedSubmissionSchema.optional(),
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
  // This retired, opaque envelope field is accepted by older workers too.
  mastery?: { followupExecution: "background-v1" };
};
type StoredOperation = {
  row: OperationRow;
  receipt: Receipt;
  evidence: Evidence;
};

// Rank across the owner's active rounds *before* limiting to one history
// page or session. Otherwise an older answer could revive a completed drill.
const followupEligibilitySQL = (forHistory = false) => `WITH graded AS (
  SELECT s.rowid AS sessionRow,s.owner_id,s.session_id,s.revision,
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
  WHERE s.owner_id=? AND s.state='active' AND COALESCE(json_extract(s.payload,'$.mode'),'recall') NOT IN ('drill','understanding')
    AND json_extract(a.value,'$.grade') IS NOT NULL
    ${
      forHistory
        ? `AND (json_extract(s.payload,'$.source.selection.materialVersionId'),
      json_extract(s.payload,'$.source.selection.setId'),json_extract(a.value,'$.questionId')) IN (
        SELECT json_extract(target.value,'$[0]'),json_extract(target.value,'$[1]'),q.value
        FROM json_each(?) target,json_each(target.value,'$[2]') q
      )`
        : ""
    }
), passed AS MATERIALIZED (
  SELECT done.owner_id,
    json_extract(done.payload,'$.guided.basis.sessionId') AS parentSession,
    json_extract(done.payload,'$.guided.basis.answerId') AS parentAnswer
  FROM private_learning_sessions done
  WHERE done.owner_id=? AND done.state='active' AND json_extract(done.payload,'$.guided.state')='passed'
), eligible AS (
  SELECT s.* FROM graded s
  WHERE s.rank=1 AND s.verdict IN ('partial','incorrect')
  AND NOT EXISTS (SELECT 1 FROM passed p WHERE p.owner_id=s.owner_id
    AND p.parentSession=s.session_id AND p.parentAnswer=s.answerId)
)`;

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
    !validGuidedVersions(value) ||
    (!!value.followupState && !value.guided) ||
    (value.reviewLegacyTask &&
      (!value.reviewBasis ||
        value.reviewLegacyTask.taskId !==
          "site_" + value.reviewBasis.answerId)) ||
    (value.reviewBasis &&
      (value.mode !== "recall" ||
        value.guided ||
        value.source.questions.length !== 1)) ||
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
  async taskDeadlineEvidence(ownerId: string, taskIds: readonly string[]) {
    owner(ownerId);
    if (
      taskIds.length > 10000 ||
      taskIds.some(
        (id) => typeof id !== "string" || id.length < 1 || id.length > 120,
      )
    )
      throw new LearningError("INVALID_INPUT", 422);
    if (!taskIds.length) return { rows: [], limited: false };
    const result = await this.db
      .prepare(
        `SELECT l.task_id AS taskId,l.evidence_json AS evidence
      FROM material_task_links l JOIN json_each(?) requested ON requested.value=l.task_id
      WHERE l.owner_id=? AND NOT EXISTS
        (SELECT 1 FROM material_lifecycle m WHERE m.owner_id=l.owner_id
          AND m.version_id=l.material_version_id AND m.state='withdrawn')
      ORDER BY l.task_id,l.material_version_id LIMIT 5001`,
      )
      .bind(JSON.stringify([...new Set(taskIds)]), ownerId)
      .all<{ taskId: string; evidence: string }>();
    if (!result.success) throw unavailable();
    return {
      rows: result.results.slice(0, 5000),
      limited: result.results.length > 5000,
    };
  }
  async tutorialComplete(ownerId: string) {
    owner(ownerId);
    return Boolean(
      await this.db
        .prepare(
          "SELECT 1 AS complete FROM private_learning_tutorial_completion WHERE owner_id=?",
        )
        .bind(ownerId)
        .first(),
    );
  }
  async completeTutorial(
    ownerId: string,
    sessionId: string,
    revision: string,
    checks: readonly SqlCheck[],
    now: string,
  ) {
    owner(ownerId);
    if (
      !uuid.safeParse(sessionId).success ||
      !uuid.safeParse(revision).success ||
      !checks.length
    )
      throw unavailable();
    const guards = checks.map((check) => {
      if (
        !check ||
        typeof check.sql !== "string" ||
        !/^\s*SELECT\b/i.test(check.sql) ||
        check.sql.length > 20000 ||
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
      return this.db
        .prepare(
          `SELECT CASE WHEN (SELECT * FROM (${check.sql}))=1 THEN 1 ELSE json('tutorial-authority-conflict') END`,
        )
        .bind(...check.bindings);
    });
    const results = await this.db.batch([
      ...guards,
      this.db
        .prepare(
          "SELECT CASE WHEN EXISTS(SELECT 1 FROM private_learning_sessions WHERE owner_id=? AND session_id=? AND revision=?) THEN 1 ELSE json('tutorial-revision-conflict') END",
        )
        .bind(ownerId, sessionId, revision),
      this.db
        .prepare(
          "INSERT INTO private_learning_tutorial_completion(owner_id,session_id,completed_at) VALUES(?,?,?) ON CONFLICT(owner_id) DO NOTHING",
        )
        .bind(ownerId, sessionId, now),
    ]);
    if (!results.every((result) => result.success)) throw unavailable();
  }
  readReviewPreferences(ownerId: string) {
    return new ReviewPreferenceStore(this.db).read(ownerId);
  }
  writeReviewPreferences(
    ownerId: string,
    input: ReviewPreferencesRequest,
    hash: string,
    checks: readonly SqlCheck[],
    now: string,
  ) {
    return new ReviewPreferenceStore(this.db).write(
      ownerId,
      input,
      hash,
      checks,
      now,
    );
  }
  async legacyReviewReceiptHash(
    ownerId: string,
    answerId: string,
  ): Promise<{
    requestHash: string;
    receiptDigest: string;
    payload: string;
    task: Record<string, unknown>;
  } | null> {
    owner(ownerId);
    if (!uuid.safeParse(answerId).success)
      throw new LearningError("INVALID_INPUT");
    const row = await this.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind(`site-task-op:${ownerId}:${answerId}`)
      .first<{ payload: string }>();
    if (!row) return null;
    try {
      const value = z
        .object({
          version: z.literal(1),
          ownerId: uuid,
          requestHash: sha256,
          saved: z.literal(true),
          operationId: uuid,
          task: z
            .object({
              id: z.string(),
              pageId: z.string().optional(),
              version: z.string(),
              reviewLink: z.unknown().optional(),
            })
            .passthrough(),
        })
        .strict()
        .parse(JSON.parse(row.payload));
      if (
        value.ownerId !== ownerId ||
        value.operationId !== answerId ||
        value.task.id !== `site_${answerId}` ||
        (value.task.pageId && value.task.pageId !== value.task.id) ||
        value.task.version !== `site:${answerId}` ||
        value.task.reviewLink !== undefined
      )
        throw new Error("invalid legacy receipt");
      return {
        requestHash: value.requestHash,
        receiptDigest: await bytesHash(new TextEncoder().encode(row.payload)),
        payload: row.payload,
        task: value.task,
      };
    } catch {
      throw unavailable();
    }
  }
  async reviewWatermark(ownerId: string): Promise<number> {
    owner(ownerId);
    const row = await this.db
      .prepare(
        "SELECT COALESCE(MAX(rowid),0) AS value FROM private_learning_operations WHERE owner_id=?",
      )
      .bind(ownerId)
      .first<{ value: number }>();
    if (!row || !Number.isSafeInteger(row.value) || row.value < 0)
      throw unavailable();
    return row.value;
  }
  async activeFollowupSession(
    ownerId: string,
    basis: { sessionId: string; answerId: string },
  ): Promise<string | null> {
    owner(ownerId);
    uuid.parse(basis.sessionId);
    uuid.parse(basis.answerId);
    const row = await this.db
      .prepare(
        `SELECT session_id AS sessionId FROM private_learning_sessions
      WHERE owner_id=? AND state='active'
        AND json_extract(payload,'$.guided.basis.sessionId')=?
        AND json_extract(payload,'$.guided.basis.answerId')=?
        AND json_extract(payload,'$.guided.state') IN ('answering','needs_correction') LIMIT 1`,
      )
      .bind(ownerId, basis.sessionId, basis.answerId)
      .first<{ sessionId: string }>();
    if (!row) return null;
    if (!uuid.safeParse(row.sessionId).success) throw unavailable();
    return row.sessionId;
  }
  async hasActiveFollowup(
    ownerId: string,
    basis: { sessionId: string; answerId: string },
  ): Promise<boolean> {
    return (await this.activeFollowupSession(ownerId, basis)) !== null;
  }
  async archivedReviewOperationIds(
    ownerId: string,
  ): Promise<readonly string[]> {
    owner(ownerId);
    const result = await this.db
      .prepare(
        `
      SELECT o.operation_id AS operationId
      FROM private_learning_operations o
      JOIN private_learning_sessions s
        ON s.owner_id=o.owner_id AND s.session_id=o.session_id
      WHERE o.owner_id=? AND o.route='open' AND s.state='archived'
    `,
      )
      .bind(ownerId)
      .all<{ operationId: string }>();
    if (!result.success) throw unavailable();
    return result.results.map((row) => row.operationId);
  }
  // Submission settles the attempt, independently of model delivery. In
  // particular an unplanned review must not be offered for scheduling again
  // while its grade is pending, failed or uncertain.
  async activeReviewAttempts(ownerId: string) {
    owner(ownerId);
    const rows = await this.db
      .prepare(
        `
      SELECT o.operation_id AS operationId,
        (EXISTS (SELECT 1 FROM private_learning_operations g
          WHERE g.owner_id=o.owner_id AND g.session_id=o.session_id AND g.route='grade')
          OR EXISTS (SELECT 1 FROM json_each(s.payload,'$.answers') a
            WHERE json_extract(a.value,'$.kind')='dont_know')) AS submitted
      FROM private_learning_operations o JOIN private_learning_sessions s
        ON s.owner_id=o.owner_id AND s.session_id=o.session_id
      WHERE o.owner_id=? AND o.route='open' AND s.state='active'
        AND json_type(s.payload,'$.reviewBasis')='object'
    `,
      )
      .bind(ownerId)
      .all<{ operationId: string; submitted: number }>();
    if (!rows.success) throw unavailable();
    return rows.results.map(({ operationId, submitted }) => ({
      operationId,
      submitted: submitted === 1,
    }));
  }
  // The suggestion window intentionally excludes archived and old sessions.
  // A task outlives that window. Look up only this owner's candidate answer IDs
  // in one query; the service still verifies each colliding creation receipt.
  async legacyReviewCandidates(ownerId: string, taskIds: readonly string[]) {
    owner(ownerId);
    const result = await this.db
      .prepare(
        `
      SELECT s.session_id AS sessionId,
        json_extract(a.value,'$.answerId') AS answerId,
        json_extract(a.value,'$.questionId') AS questionId,
        json_extract(s.payload,'$.source.selection.materialVersionId') AS materialVersionId,
        json_extract(s.payload,'$.source.selection.setId') AS setId,
        json_extract(s.payload,'$.source.selection.setRevision') AS setRevision
      FROM private_learning_sessions s, json_each(s.payload,'$.answers') a
      WHERE s.owner_id=? AND json_extract(s.payload,'$.erased') IS NOT 1
        AND json_type(a.value,'$.grade.report.review')='object'
        AND 'site_'||json_extract(a.value,'$.answerId') IN (SELECT value FROM json_each(?))
    `,
      )
      .bind(ownerId, JSON.stringify(taskIds))
      .all<{
        sessionId: string;
        answerId: string;
        questionId: string;
        materialVersionId: string;
        setId: string;
        setRevision: string;
      }>();
    if (!result.success) throw unavailable();
    return result.results.map((row) => ({ ...row, version: 1 as const }));
  }
  async reviewEvidence(ownerId: string) {
    owner(ownerId);
    const result = await this.db
      .prepare(
        `
      WITH saves_window AS MATERIALIZED (
        SELECT rowid AS seq,session_id,evidence FROM private_learning_operations
        WHERE owner_id=? AND route='save' ORDER BY rowid DESC LIMIT 10000
      ), latest_saves AS MATERIALIZED (
        SELECT MAX(seq) AS seq FROM saves_window
        GROUP BY session_id,strftime('%Y-%m-%d',json_extract(evidence,'$.session.updatedAt'),'+08:00')
      ), grades_window AS MATERIALIZED (
        SELECT rowid AS seq FROM private_learning_operations
        WHERE owner_id=? AND route='grade.complete' ORDER BY rowid DESC LIMIT 1000
      ), recent_ids AS MATERIALIZED (
        SELECT seq FROM latest_saves
        UNION ALL SELECT seq FROM grades_window
        ORDER BY seq DESC LIMIT 1000
      ), recent AS MATERIALIZED (
        SELECT o.rowid AS seq,o.owner_id,o.session_id,o.route,o.evidence
        FROM recent_ids r JOIN private_learning_operations o ON o.rowid=r.seq
      )
      SELECT (SELECT MIN(saved.rowid) FROM private_learning_operations saved
        WHERE saved.owner_id=o.owner_id AND saved.session_id=o.session_id AND saved.route='save'
          AND EXISTS(SELECT 1 FROM json_each(saved.evidence,'$.session.answers') prior
            WHERE json_extract(prior.value,'$.answerId')=json_extract(a.value,'$.answerId'))
        ) AS sequence, o.route,
        o.session_id AS sessionId,
        json_extract(o.evidence,'$.session.source.selection') AS selection,
        json_extract(o.evidence,'$.session.source.fingerprint') AS fingerprint,
        json_extract(a.value,'$.questionId') AS questionId,
        json_extract(a.value,'$.answerId') AS answerId,
        strftime('%Y-%m-%d',json_extract(a.value,'$.savedAt'),'+08:00') AS day,
        strftime('%Y-%m-%d',CASE WHEN o.route='save' THEN json_extract(a.value,'$.savedAt')
          ELSE json_extract(o.evidence,'$.session.updatedAt') END,'+08:00') AS anchorDay,
        CASE WHEN o.route='save' THEN 'dont_know' ELSE json_extract(a.value,'$.grade.verdict') END AS result,
        COALESCE(json_extract(a.value,'$.condition'),'unknown') AS condition
      FROM recent o
      JOIN private_learning_sessions s ON s.owner_id=o.owner_id AND s.session_id=o.session_id,
        json_each(o.evidence,'$.session.answers') a
      WHERE o.owner_id=? AND s.state='active' AND json_extract(s.payload,'$.erased') IS NOT 1
        AND COALESCE(json_extract(o.evidence,'$.session.mode'),'recall') NOT IN ('drill','understanding')
        AND json_type(o.evidence,'$.session.guided') IS NULL
        AND ((o.route='save' AND json_extract(a.value,'$.kind')='dont_know'
             AND EXISTS(SELECT 1 FROM json_each(s.payload,'$.answers') current
               WHERE json_extract(current.value,'$.answerId')=json_extract(a.value,'$.answerId')))
          OR (o.route='grade.complete' AND json_extract(a.value,'$.grade.verdict') IN ('correct','partial','incorrect')
             AND COALESCE(json_array_length(a.value,'$.grade.formatIssues'),0)=0
             AND EXISTS(SELECT 1 FROM json_each(o.evidence,'$.session.job.answerIds') ids
               WHERE ids.value=json_extract(a.value,'$.answerId'))))
      ORDER BY o.seq DESC,CAST(a.key AS INTEGER) DESC LIMIT 10000
    `,
      )
      .bind(ownerId, ownerId, ownerId)
      .all<{
        sequence: number;
        route: string;
        sessionId: string;
        selection: string;
        fingerprint: string;
        questionId: string;
        answerId: string;
        day: string;
        anchorDay: string;
        result: string;
        condition: string;
      }>();
    if (!result.success) throw unavailable();
    return result.results.map((row) => {
      const selection = parsed(selectionSchema, row.selection);
      if (
        !Number.isSafeInteger(row.sequence) ||
        !uuid.safeParse(row.sessionId).success ||
        !uuid.safeParse(row.answerId).success ||
        !sha256.safeParse(row.fingerprint).success ||
        !selection.questionIds.includes(row.questionId) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.anchorDay) ||
        !["save", "grade.complete"].includes(row.route) ||
        !["dont_know", "correct", "partial", "incorrect"].includes(
          row.result,
        ) ||
        !["unknown", "independent", "hinted"].includes(row.condition)
      )
        throw unavailable();
      return {
        order: row.sequence,
        route: row.route as "save" | "grade.complete",
        sessionId: row.sessionId,
        selection,
        fingerprint: row.fingerprint,
        questionId: row.questionId,
        answerId: row.answerId,
        day: row.day,
        anchorDay: row.anchorDay,
        result: row.result as "dont_know" | "correct" | "partial" | "incorrect",
        condition: row.condition as "unknown" | "independent" | "hinted",
      };
    });
  }
  async calendarActivity(ownerId: string, from: string, to: string) {
    owner(ownerId);
    // Preserve the latest snapshot per session/day before applying the bound.
    // Repeated autosaves no longer crowd out a different day's activity. This
    // remains bounded historical reconstruction, not a full activity index.
    const result = await this.db
      .prepare(
        `
      WITH saves_window AS MATERIALIZED (
        SELECT rowid AS seq,session_id,evidence FROM private_learning_operations
        WHERE owner_id=? AND (route='save' OR (route='grade' AND json_extract(evidence,'$.session.mode')='drill'))
          AND strftime('%Y-%m-%d',json_extract(evidence,'$.session.updatedAt'),'+08:00') BETWEEN ? AND ?
        ORDER BY rowid DESC LIMIT 10000
      ), latest_day AS MATERIALIZED (
        SELECT MAX(seq) AS seq FROM saves_window
        GROUP BY session_id,strftime('%Y-%m-%d',json_extract(evidence,'$.session.updatedAt'),'+08:00')
        ORDER BY seq DESC LIMIT 1000
      ), recent AS MATERIALIZED (
        SELECT o.rowid AS seq,o.owner_id,o.session_id,o.route,o.evidence
        FROM latest_day d JOIN private_learning_operations o ON o.rowid=d.seq
      ), candidates AS MATERIALIZED (
      SELECT o.seq AS seq, CAST(a.key AS INTEGER) AS answerIndex,
        json_extract(o.evidence,'$.session.sessionId') AS sessionId,
        json_extract(o.evidence,'$.session.source.selection.materialVersionId') AS materialVersionId,
        json_extract(o.evidence,'$.session.source.selection.setId') AS setId,
        json_extract(o.evidence,'$.session.source.selection.setRevision') AS setRevision,
        json_extract(a.value,'$.questionId') AS questionId,
        json_extract(a.value,'$.answerId') AS answerId,
        COALESCE(json_extract(a.value,'$.kind'),'text') AS kind,
        CASE WHEN json_extract(a.value,'$.kind')='dont_know' THEN 'recall'
          WHEN json_extract(o.evidence,'$.session.mode')='drill'
          OR json_type(o.evidence,'$.session.guided')='object'
          OR json_extract(a.value,'$.condition')='hinted'
          THEN 'guided' ELSE 'recall' END AS category,
        json_extract(a.value,'$.text') AS answerText,
        strftime('%Y-%m-%d',json_extract(a.value,'$.savedAt'),'+08:00') AS day,
        NOT EXISTS(SELECT 1 FROM json_each(s.payload,'$.answers') current
          WHERE json_extract(current.value,'$.answerId')=json_extract(a.value,'$.answerId')
            AND json_extract(current.value,'$.grade') IS NOT NULL) AS pending
      FROM recent o
      JOIN private_learning_sessions s ON s.owner_id=o.owner_id AND s.session_id=o.session_id,
        json_each(o.evidence,'$.session.answers') a
      WHERE o.owner_id=? AND o.route IN ('save','grade') AND s.state='active'
        AND json_extract(s.payload,'$.erased') IS NOT 1
        AND COALESCE(json_extract(o.evidence,'$.session.mode'),'recall') != 'understanding'
        AND strftime('%Y-%m-%d',json_extract(o.evidence,'$.session.updatedAt'),'+08:00') BETWEEN ? AND ?
        AND strftime('%Y-%m-%d',json_extract(a.value,'$.savedAt'),'+08:00') BETWEEN ? AND ?
      ORDER BY o.seq DESC, CAST(a.key AS INTEGER) DESC LIMIT 10000
      ), origins AS MATERIALIZED (
        SELECT candidate.sessionId,candidate.answerId,
          (SELECT MIN(saved.rowid) FROM private_learning_operations saved
           WHERE saved.owner_id=? AND saved.session_id=candidate.sessionId AND saved.route IN ('save','grade')
             AND EXISTS(SELECT 1 FROM json_each(saved.evidence,'$.session.answers') prior
               WHERE json_extract(prior.value,'$.answerId')=candidate.answerId)
          ) AS answerSeq
        FROM candidates candidate GROUP BY candidate.sessionId,candidate.answerId
      )
      SELECT candidate.*,origins.answerSeq FROM candidates candidate
        JOIN origins ON origins.sessionId=candidate.sessionId AND origins.answerId=candidate.answerId
        ORDER BY candidate.seq DESC,candidate.answerIndex DESC
    `,
      )
      .bind(ownerId, from, to, ownerId, from, to, from, to, ownerId)
      .all<{
        seq: number;
        answerSeq: number;
        sessionId: string;
        materialVersionId: string;
        setId: string;
        setRevision: string;
        questionId: string;
        answerId: string;
        kind: string;
        category: string;
        answerText: string;
        day: string;
        pending: number;
      }>();
    if (!result.success) throw unavailable();
    const perSession = new Map<string, (typeof result.results)[number]>();
    for (const row of result.results) {
      if (
        !Number.isSafeInteger(row.answerSeq) ||
        !uuid.safeParse(row.sessionId).success ||
        !uuid.safeParse(row.materialVersionId).success ||
        !uuid.safeParse(row.setId).success ||
        !uuid.safeParse(row.answerId).success ||
        typeof row.questionId !== "string" ||
        !row.questionId ||
        typeof row.setRevision !== "string" ||
        !row.setRevision ||
        typeof row.answerText !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
        !["text", "dont_know"].includes(row.kind)
      )
        throw unavailable();
      const key = JSON.stringify([
        row.day,
        row.sessionId,
        row.materialVersionId,
        row.setId,
        row.setRevision,
        row.questionId,
      ]);
      if (!perSession.has(key)) perSession.set(key, row);
    }
    // Different sessions may answer the same question on one day. The latest
    // actual answer save wins, not the latest snapshot that happened to contain
    // it. "dontKnow" is a latest daily state, not a count of all selections.
    // An empty draft cannot erase another session's valid saved answer.
    const perQuestion = new Map<string, (typeof result.results)[number]>();
    for (const row of perSession.values()) {
      if (row.kind !== "dont_know" && !row.answerText.trim()) continue;
      const key = JSON.stringify([
        row.day,
        row.category,
        ...(row.category === "guided" ? [row.sessionId] : []),
        row.materialVersionId,
        row.setId,
        row.setRevision,
        row.questionId,
      ]);
      const previous = perQuestion.get(key);
      if (!previous || row.answerSeq > previous.answerSeq)
        perQuestion.set(key, row);
    }
    const activity: Record<
      string,
      import("../../lib/learning/calendar-provenance").CalendarActivityDay
    > = {};
    const sourcesByDay = new Map<
      string,
      Map<
        string,
        NonNullable<
          import("../../lib/learning/calendar-provenance").CalendarActivityDay["sources"]
        >[number]
      >
    >();
    for (const row of perQuestion.values()) {
      const zero = () => ({
        answered: 0,
        dontKnow: 0,
        pending: 0,
        guidedAnswered: 0,
        guidedPending: 0,
      });
      const day = (activity[row.day] ??= { ...zero(), sources: [] });
      const sourceKey = JSON.stringify([row.materialVersionId, row.sessionId]);
      let daySources = sourcesByDay.get(row.day);
      if (!daySources) {
        daySources = new Map();
        sourcesByDay.set(row.day, daySources);
      }
      let source = daySources.get(sourceKey);
      if (!source) {
        source = {
          ...zero(),
          materialVersionId: row.materialVersionId,
          sessionId: row.sessionId,
        };
        day.sources!.push(source);
        daySources.set(sourceKey, source);
      }
      for (const target of [day, source]) {
        if (row.category === "guided") {
          if (row.kind === "text") {
            target.guidedAnswered++;
            if (row.pending) target.guidedPending++;
          }
        } else if (row.kind === "dont_know") target.dontKnow++;
        else {
          target.answered++;
          if (row.pending) target.pending++;
        }
      }
    }
    return activity;
  }
  async followupCandidates(
    ownerId: string,
    basis?: { sessionId: string; answerId: string },
    materialVersionId?: string,
    cursor?: import("../../lib/learning/domain").FollowupCursor,
    sourceSessionId?: string,
  ) {
    owner(ownerId);
    if (basis) {
      uuid.parse(basis.sessionId);
      uuid.parse(basis.answerId);
    }
    if (materialVersionId) uuid.parse(materialVersionId);
    if (sourceSessionId) uuid.parse(sourceSessionId);
    if (
      cursor &&
      (!followupCursorSchema.safeParse(cursor).success ||
        cursor.ownerId !== ownerId ||
        cursor.materialVersionId !== (materialVersionId ?? null))
    )
      throw new LearningError("INVALID_INPUT", 422);
    const rows = await timeLearning("db_read", () =>
      this.db
        .prepare(
          `${followupEligibilitySQL()}
      SELECT s.owner_id,s.session_id,s.revision,s.state,s.created_at,s.updated_at,s.payload,e.answerId
      FROM eligible e JOIN private_learning_sessions s ON s.rowid=e.sessionRow AND s.owner_id=e.owner_id
        WHERE (? IS NULL OR (s.session_id=? AND e.answerId=?))
        AND (? IS NULL OR json_extract(s.payload,'$.source.selection.materialVersionId')=?)
        AND (? IS NULL OR s.session_id=?)
        AND (? IS NULL OR s.updated_at < ? OR (s.updated_at = ? AND s.session_id > ?) OR (s.updated_at = ? AND s.session_id = ? AND e.answerId > ?))
      ORDER BY s.updated_at DESC,s.session_id,e.answerId LIMIT 20
    `,
        )
        .bind(
          ownerId,
          ownerId,
          basis?.sessionId ?? null,
          basis?.sessionId ?? null,
          basis?.answerId ?? null,
          materialVersionId ?? null,
          materialVersionId ?? null,
          sourceSessionId ?? null,
          sourceSessionId ?? null,
          cursor?.updatedAt ?? null,
          cursor?.updatedAt ?? null,
          cursor?.updatedAt ?? null,
          cursor?.sessionId ?? null,
          cursor?.updatedAt ?? null,
          cursor?.sessionId ?? null,
          cursor?.answerId ?? null,
        )
        .all<SessionRow & { answerId: string }>(),
    );
    if (!rows.success) throw unavailable();
    return rows.results.map((row) => {
      if (row.owner_id !== ownerId || !uuid.safeParse(row.answerId).success)
        throw unavailable();
      return { session: this.decodeSession(row), answerId: row.answerId };
    });
  }
  async passedFollowupAnswerIds(ownerId: string, sessionId: string) {
    owner(ownerId);
    uuid.parse(sessionId);
    const rows = await timeLearning("db_read", () =>
      this.db
        .prepare(
          `SELECT DISTINCT json_extract(payload,'$.guided.basis.answerId') AS answerId
       FROM private_learning_sessions
       WHERE owner_id=? AND state='active' AND json_extract(payload,'$.mode')='drill'
         AND json_extract(payload,'$.guided.basis.sessionId')=?
         AND json_extract(payload,'$.guided.state')='passed'
         AND json_extract(payload,'$.answers[#-1].grade.verdict')='correct'
         AND COALESCE(json_array_length(payload,'$.answers[#-1].grade.formatIssues'),0)=0`,
        )
        .bind(ownerId, sessionId)
        .all<{ answerId: string }>(),
    );
    if (!rows.success) throw unavailable();
    return rows.results.map((row) => uuid.parse(row.answerId));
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
      WHERE owner_id=? AND state='active' AND json_extract(payload,'$.mode')='drill'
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
  private decodeSession(row: SessionRow, projected?: unknown): LearningSession {
    const value =
      projected === undefined
        ? parsed(sessionSchema, row.payload)
        : (() => {
            const checked = sessionSchema.safeParse(projected);
            if (!checked.success) throw unavailable();
            return checked.data;
          })();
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
  // Unlike the history list, coverage may span many pages of active rounds.
  // Project only distinct IDs for this exact question set, never answer text.
  async coveredQuestionIds(ownerId: string, source: QuestionSetRef) {
    owner(ownerId);
    const result = await timeLearning("db_read", () =>
      this.db
        .prepare(
          `SELECT DISTINCT json_extract(a.value,'$.questionId') AS question_id
           FROM private_learning_sessions s, json_each(s.payload,'$.answers') a
           WHERE s.owner_id=? AND s.state='active'
             AND json_extract(s.payload,'$.ownerId')=s.owner_id
             AND json_extract(s.payload,'$.erased') IS NOT 1
             AND COALESCE(json_extract(s.payload,'$.mode'),'recall') NOT IN ('drill','understanding')
             AND json_type(s.payload,'$.guided') IS NULL
             AND json_extract(s.payload,'$.source.selection.materialVersionId')=?
             AND json_extract(s.payload,'$.source.selection.setId')=?
             AND json_extract(s.payload,'$.source.selection.setRevision')=?
             AND (json_extract(a.value,'$.kind')='dont_know'
               OR length(trim(json_extract(a.value,'$.text')))>0)
           LIMIT 101`,
        )
        .bind(
          ownerId,
          source.materialVersionId,
          source.setId,
          source.setRevision,
        )
        .all<{ question_id: string }>(),
    );
    if (!result.success || result.results.length > 100) throw unavailable();
    return result.results.map((row) => row.question_id);
  }
  async dashboardAnswerFacts(ownerId: string): Promise<{
    facts: readonly DashboardAnswerFact[];
    limited: boolean;
  }> {
    owner(ownerId);
    const result = await timeLearning("db_read", () =>
      this.db
        .prepare(
          `SELECT s.owner_id AS owner_id,
            s.session_id AS session_id,
            json_extract(s.payload,'$.source.selection.materialVersionId') AS material_version_id,
            COALESCE(json_extract(s.payload,'$.mode'),'recall') AS mode,
            CASE WHEN json_type(s.payload,'$.reviewBasis')='object' THEN 1 ELSE 0 END AS is_review,
            json_extract(a.value,'$.answerId') AS answer_id,
            json_extract(a.value,'$.questionId') AS question_id,
            json_extract(a.value,'$.savedAt') AS saved_at,
            json_extract(a.value,'$.kind') AS kind,
            CASE WHEN length(trim(COALESCE(json_extract(a.value,'$.text'),'')))>0 THEN 1 ELSE 0 END AS has_text,
            CASE WHEN COALESCE(json_array_length(a.value,'$.grade.formatIssues'),0)=0
              THEN json_extract(a.value,'$.grade.verdict') END AS verdict,
            CASE WHEN COALESCE(json_array_length(a.value,'$.grade.formatIssues'),0)=0
              THEN json_extract(a.value,'$.grade.report.review.generatedAt') END AS review_generated_at,
            CASE WHEN COALESCE(json_array_length(a.value,'$.grade.formatIssues'),0)=0
              THEN json_extract(a.value,'$.grade.report.review.options') END AS review_options
          FROM private_learning_sessions s, json_each(s.payload,'$.answers') a
          WHERE s.owner_id=?
            AND json_extract(s.payload,'$.erased') IS NOT 1
            AND s.state='active'
          ORDER BY s.updated_at DESC, s.session_id
          LIMIT 5001`,
        )
        .bind(ownerId)
        .all<{
          owner_id: string;
          session_id: string;
          material_version_id: string | null;
          mode: string | null;
          is_review: number;
          answer_id: string | null;
          question_id: string | null;
          saved_at: string | null;
          kind: string | null;
          has_text: number | null;
          verdict: string | null;
          review_generated_at: string | null;
          review_options: string | null;
        }>(),
    );
    if (!result.success) throw unavailable();
    const limited = result.results.length > 5000;
    const facts: DashboardAnswerFact[] = [];
    for (const row of result.results.slice(0, 5000)) {
      if (row.owner_id !== ownerId) throw new LearningError("FORBIDDEN", 403);
      let options: unknown = row.review_options;
      if (typeof options === "string") {
        try {
          options = JSON.parse(options);
        } catch {
          options = null;
        }
      }
      const parsed = dashboardAnswerFactSchema.safeParse({
        ownerId: row.owner_id,
        materialVersionId: row.material_version_id,
        sessionId: row.session_id,
        mode:
          row.mode === "drill" || row.mode === "understanding"
            ? row.mode
            : "recall",
        review: row.is_review === 1,
        answerId: row.answer_id,
        questionId: row.question_id,
        savedAt: row.saved_at,
        kind: row.kind === "dont_know" || row.kind === "text" ? row.kind : null,
        hasText: row.has_text === 1,
        verdict:
          row.verdict === "correct" ||
          row.verdict === "partial" ||
          row.verdict === "incorrect"
            ? row.verdict
            : null,
        reviewGeneratedAt: row.review_generated_at,
        reviewAfterDays: parseReviewAfterDays(options),
      });
      if (parsed.success) facts.push(parsed.data);
    }
    return { facts, limited };
  }
  async dashboardQuestionCounts(
    ownerId: string,
  ): Promise<readonly { materialVersionId: string; questionCount: number }[]> {
    owner(ownerId);
    const counts = new Map<string, number>();
    const accept = (
      rows: readonly {
        material_version_id: string;
        question_count: number | null;
      }[],
    ) => {
      for (const row of rows) {
        if (
          counts.has(row.material_version_id) ||
          !uuid.safeParse(row.material_version_id).success ||
          !Number.isInteger(row.question_count) ||
          row.question_count == null ||
          row.question_count < 1 ||
          row.question_count > 100
        )
          continue;
        counts.set(row.material_version_id, row.question_count);
      }
    };
    const read = async (sql: string, bindings: readonly string[]) => {
      try {
        const result = await timeLearning("db_read", () =>
          this.db
            .prepare(sql)
            .bind(...bindings)
            .all<{
              material_version_id: string;
              question_count: number | null;
            }>(),
        );
        if (!result.success) throw unavailable();
        accept(result.results);
      } catch (error) {
        if (error instanceof LearningError) throw error;
        if (!/no such table/i.test(String(error))) throw unavailable();
      }
    };
    // Production questions live on committed intakes / OCR drafts. The
    // verified initial-questions table is a fallback, not a new migration.
    await read(
      `SELECT r.version_id AS material_version_id,
        CASE
          WHEN COALESCE(json_array_length(i.payload,'$.draft.value.recallQuestions'),0)>0
            THEN json_array_length(i.payload,'$.draft.value.recallQuestions')
          WHEN COALESCE(json_array_length(i.payload,'$.status.generatedQuestions.questions'),0)>0
            THEN json_array_length(i.payload,'$.status.generatedQuestions.questions')
          ELSE NULL
        END AS question_count
      FROM material_upload_receipts r
      JOIN (
        SELECT owner_id, version_id, MAX(committed_at) AS committed_at
        FROM material_upload_receipts
        WHERE owner_id=? AND committed_at IS NOT NULL AND revoked_at IS NULL
        GROUP BY owner_id, version_id
      ) latest
        ON latest.owner_id=r.owner_id
        AND latest.version_id=r.version_id
        AND latest.committed_at=r.committed_at
      JOIN material_intakes i
        ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id AND i.state='committed'
      WHERE r.owner_id=? AND r.revoked_at IS NULL
      LIMIT 1000`,
      [ownerId, ownerId],
    );
    await read(
      `SELECT version_id AS material_version_id,
        json_array_length(payload,'$.checkpoint.result.draft.recallQuestions') AS question_count
      FROM material_ocr_revisions
      WHERE owner_id=? AND state='complete'
      LIMIT 1000`,
      [ownerId],
    );
    await read(
      `SELECT q.version_id AS material_version_id,
        json_array_length(q.payload,'$.questions') AS question_count
      FROM material_initial_questions q
      JOIN material_upload_receipts r ON r.version_id=q.version_id
      JOIN (
        SELECT r2.version_id AS version_id, MAX(q2.revision) AS revision
        FROM material_upload_receipts r2
        JOIN material_initial_questions q2 ON q2.version_id=r2.version_id
        WHERE r2.owner_id=? AND r2.revoked_at IS NULL
        GROUP BY r2.version_id
      ) latest ON latest.version_id=q.version_id AND latest.revision=q.revision
      WHERE r.owner_id=? AND r.revoked_at IS NULL
      LIMIT 1000`,
      [ownerId, ownerId],
    );
    return [...counts.entries()]
      .slice(0, 1000)
      .map(([materialVersionId, questionCount]) => ({
        materialVersionId,
        questionCount,
      }));
  }
  async history(
    ownerId: string,
    limit: number,
    kind?: "practice" | "understanding",
    before?: { updatedAt: string; sessionId: string },
  ): Promise<
    readonly Pick<
      LearningSession,
      "sessionId" | "revision" | "state" | "createdAt" | "updatedAt" | "mode"
    >[]
  > {
    owner(ownerId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new LearningError("INVALID_INPUT");
    if (
      before &&
      (!uuid.safeParse(before.sessionId).success ||
        !Number.isFinite(Date.parse(before.updatedAt)))
    )
      throw new LearningError("INVALID_INPUT");
    try {
      const result = await timeLearning("db_read", () =>
        this.db
          .prepare(
            "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.erased') IS NOT 1 AND (? IS NULL OR CASE WHEN json_extract(payload,'$.mode')='understanding' THEN 'understanding' ELSE 'practice' END=?) AND (? IS NULL OR updated_at<? OR (updated_at=? AND session_id>?)) ORDER BY updated_at DESC,session_id LIMIT ?",
          )
          .bind(
            ownerId,
            kind ?? null,
            kind ?? null,
            before?.updatedAt ?? null,
            before?.updatedAt ?? null,
            before?.updatedAt ?? null,
            before?.sessionId ?? null,
            limit,
          )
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
    kind?: "practice" | "understanding" | "drill",
    options?: {
      materialVersionId?: string;
      cursor?: import("../../lib/learning/domain").FollowupHistoryCursor;
      activeOnly?: boolean;
      includeFollowups?: boolean;
      before?: { updatedAt: string; sessionId: string };
    },
  ): Promise<readonly LearningHistorySnapshot[]> {
    owner(ownerId);
    if (options?.materialVersionId) uuid.parse(options.materialVersionId);
    if (
      options?.cursor &&
      (!followupHistoryCursorSchema.safeParse(options.cursor).success ||
        options.cursor.ownerId !== ownerId ||
        options.cursor.materialVersionId !==
          (options.materialVersionId ?? null))
    )
      throw new LearningError("INVALID_INPUT", 422);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new LearningError("INVALID_INPUT");
    if (
      options?.before &&
      (!uuid.safeParse(options.before.sessionId).success ||
        !Number.isFinite(Date.parse(options.before.updatedAt)))
    )
      throw new LearningError("INVALID_INPUT");
    try {
      const result = await timeLearning("db_read", () =>
        this.db
          .prepare(
            `WITH selected AS MATERIALIZED (SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions
             WHERE owner_id=? AND json_extract(payload,'$.erased') IS NOT 1
             AND (? IS NULL OR (?='drill' AND json_extract(payload,'$.mode')='drill') OR (? IN ('practice','understanding') AND CASE WHEN json_extract(payload,'$.mode')='understanding' THEN 'understanding' ELSE 'practice' END=?))
             AND (?=0 OR state='active')
             AND (? IS NULL OR json_extract(payload,'$.source.selection.materialVersionId')=?)
             AND (? IS NULL OR updated_at < ? OR (updated_at=? AND session_id>?))
             ORDER BY updated_at DESC,session_id LIMIT ?),
             compacted AS MATERIALIZED (SELECT *, CASE WHEN json_type(payload,'$.job.validatedGrade.items')='array'
               AND length(json_extract(payload,'$.job.validatedGrade.items'))>=8192
               THEN (SELECT json_group_array(CASE WHEN item.type='object' THEN
                 (SELECT answer.key FROM json_each(payload,'$.answers') answer
                  WHERE CASE WHEN answer.type='object' THEN
                    CASE WHEN json_type(answer.value,'$.grade')='object'
                      THEN json(json_extract(answer.value,'$.grade'))=json(item.value)
                      ELSE 0 END ELSE 0 END LIMIT 1)
                 ELSE NULL END) FROM json_each(payload,'$.job.validatedGrade.items') item)
               ELSE NULL END AS item_indices FROM selected)
             SELECT owner_id,session_id,revision,state,created_at,updated_at,
               CASE WHEN item_indices IS NOT NULL AND NOT EXISTS(SELECT 1 FROM json_each(item_indices) WHERE value IS NULL)
                 THEN json_remove(payload,'$.job.validatedGrade.items') ELSE payload END AS payload,
               CASE WHEN item_indices IS NOT NULL AND NOT EXISTS(SELECT 1 FROM json_each(item_indices) WHERE value IS NULL)
                 THEN item_indices ELSE NULL END AS item_indices
             FROM compacted ORDER BY updated_at DESC,session_id`,
          )
          .bind(
            ownerId,
            kind ?? null,
            kind ?? null,
            kind ?? null,
            kind ?? null,
            options?.activeOnly ? 1 : 0,
            options?.materialVersionId ?? null,
            options?.materialVersionId ?? null,
            options?.cursor?.updatedAt ?? options?.before?.updatedAt ?? null,
            options?.cursor?.updatedAt ?? options?.before?.updatedAt ?? null,
            options?.cursor?.updatedAt ?? options?.before?.updatedAt ?? null,
            options?.cursor?.sessionId ?? options?.before?.sessionId ?? null,
            limit,
          )
          .all<SessionRow & { item_indices: string | null }>(),
      );
      if (!result.success) throw unavailable();
      const possible = new Map<string, Set<string>>();
      const targets: [string, string, string[]][] = [];
      const snapshots: LearningHistorySnapshot[] = result.results.map((row) => {
        let session: LearningSession;
        if (row.item_indices === null) session = this.decodeSession(row);
        else {
          // The SQL only removes an item after proving its exact JSON is also
          // present as an answer grade. Reconstruct before the same strict
          // session and consistency validation used for full reads.
          const value = JSON.parse(row.payload);
          const indices = z
            .array(z.number().int().nonnegative().max(99))
            .max(20)
            .parse(JSON.parse(row.item_indices));
          if (
            !Array.isArray(value?.answers) ||
            !value?.job?.validatedGrade ||
            indices.some((index) => !value.answers[index]?.grade)
          )
            throw unavailable();
          value.job.validatedGrade.items = indices.map(
            (index) => value.answers[index].grade,
          );
          session = this.decodeSession(row, value);
        }
        const { sessionId, revision, state, createdAt, updatedAt, mode } =
          session;
        // Match readFollowupRound's latest graded answer for each question.
        // Preserve old drafts without promoting them to a graded response.
        const checkFollowups =
          options?.includeFollowups &&
          kind === "practice" &&
          state === "active" &&
          mode !== "drill" &&
          mode !== "understanding";
        if (checkFollowups) {
          const ids = new Set<string>();
          const questions: string[] = [];
          for (const { questionId } of session.source.questions) {
            const answer = session.answers.findLast(
              (item) => item.questionId === questionId && item.grade,
            );
            if (answer && followupFeedback(session, answer.answerId)) {
              ids.add(answer.answerId);
              questions.push(questionId);
            }
          }
          if (ids.size) {
            possible.set(sessionId, ids);
            const { materialVersionId, setId } = session.source.selection;
            targets.push([materialVersionId, setId, questions]);
          }
        }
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
          continuation: learningContinuation(session),
          jobOperationId: session.job?.operationId ?? null,
          ...(session.followupState
            ? { followupState: session.followupState }
            : {}),
          ...(session.guided
            ? {
                followupPrompt: Array.from(session.guided.prompt)
                  .slice(0, 180)
                  .join(""),
                basis: session.guided.basis,
              }
            : {}),
          ...(session.mode === "understanding" && session.understanding
            ? {
                understandingQuestion: session.understanding.question,
                understandingHistory: understandingSummary(session),
                understandingPage:
                  session.source.questions[0]?.sources[0]?.page,
                ...(session.understanding.excerpt
                  ? {
                      understandingTopic: Array.from(
                        session.understanding.excerpt,
                      )
                        .slice(0, 100)
                        .join(""),
                    }
                  : {}),
                ...(session.answers.length > 1
                  ? {
                      understandingAssistance:
                        session.answers.at(-1)?.condition,
                      understandingCheck: session.answers.at(-1)?.grade
                        ?.formatIssues?.length
                        ? ("pending" as const)
                        : (session.answers.at(-1)?.grade?.verdict ??
                          ("pending" as const)),
                    }
                  : {}),
              }
            : {}),
          ...learningAnswerCounts(session),
          ...(checkFollowups && !possible.has(sessionId)
            ? { availableFollowups: 0 }
            : {}),
        };
      });
      if (possible.size) {
        // One bounded, ID-only read for the page. If qualification cannot be
        // verified, keep history readable and leave its count unknown.
        const candidates = await timeLearning("db_read", () =>
          this.db
            .prepare(
              `${followupEligibilitySQL(true)}
              SELECT session_id, revision, answerId FROM eligible
              WHERE session_id IN (SELECT value FROM json_each(?))`,
            )
            .bind(
              ownerId,
              JSON.stringify(targets),
              ownerId,
              JSON.stringify([...possible.keys()]),
            )
            .all<{ session_id: string; revision: string; answerId: string }>(),
        ).catch(() => null);
        if (candidates?.success) {
          for (const snapshot of snapshots) {
            const { sessionId, revision } = snapshot.entry;
            const ids = possible.get(sessionId);
            if (ids)
              snapshot.availableFollowups = candidates.results.filter(
                (item) =>
                  item.session_id === sessionId &&
                  item.revision === revision &&
                  ids.has(item.answerId),
              ).length;
          }
        }
      }
      return snapshots;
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
  // An answer may outlive session.job. Resolve it against immutable grade
  // admissions, never against session.updatedAt or the current quota day.
  async followupOperation(
    ownerId: string,
    sessionId: string,
    answerId: string,
  ) {
    owner(ownerId);
    const row = await this.db
      .prepare(
        `SELECT operation_id FROM private_learning_operations
      WHERE owner_id=? AND session_id=? AND route='grade'
        AND json_extract(evidence,'$.session.job.answerIds[0]')=?
      ORDER BY rowid DESC LIMIT 1`,
      )
      .bind(ownerId, uuid.parse(sessionId), uuid.parse(answerId))
      .first<{ operation_id: string }>();
    return row ? uuid.parse(row.operation_id) : null;
  }
  async gradeDelivery(
    ownerId: string,
    sessionId: string,
    operationId: string,
    attempt?: { attemptId: string; requestHash: string; fingerprint: string },
  ): Promise<import("../../lib/learning/domain").GradeDelivery> {
    owner(ownerId);
    if (
      !uuid.safeParse(sessionId).success ||
      !uuid.safeParse(operationId).success
    )
      throw new LearningError("INVALID_INPUT");
    const unknown = {
      delivery: "unknown",
      accounting: "unknown",
      questions: null,
    } as const;
    const rows = await this.db
      .prepare(
        `SELECT a.state,a.questions,a.sent_at,a.settled_at,a.charged_cost_micros,
        m.attempt_id, m.state AS model_state,
        a.request_hash AS budget_request_hash, a.budget_binding, a.reserved_cost_micros,
        json_extract(a.budget_binding,'$.request') AS budget_request,
        json_extract(m.payload,'$.result') AS model_result,
        json_extract(m.payload,'$.resultHash') AS model_result_hash,
        json_extract(m.payload,'$.start.payloadHash') AS payload_hash,
        json_extract(m.payload,'$.start.sourceFingerprint') AS fingerprint,
        json_extract(m.payload,'$.result.attemptId') AS result_attempt,
        json_extract(m.payload,'$.result.operationId') AS result_operation,
        json_extract(m.payload,'$.result.payloadHash') AS result_payload,
        json_extract(a.budget_binding,'$.request.payloadHash') AS budget_hash,
        json_extract(a.budget_binding,'$.request.sourceFingerprint') AS budget_fingerprint,
        json_extract(a.budget_binding,'$.accounting') AS accounting,
        json_extract(m.payload,'$.result.billing') AS billing
       FROM private_learning_model_calls m
       JOIN ai_daily_usage a ON a.attempt_id=m.attempt_id
       WHERE m.owner_id=? AND m.session_id=? AND a.principal_key='native:'||m.owner_id
         AND a.purpose='practice' AND json_extract(m.payload,'$.start.operationId')=?
         AND json_extract(m.payload,'$.start.attemptId')=a.attempt_id
         AND json_extract(a.budget_binding,'$.request.attemptId')=a.attempt_id
         AND json_extract(a.budget_binding,'$.request.operationId')=?
         AND json_extract(a.budget_binding,'$.request.resource.id')=m.session_id
         AND json_extract(a.budget_binding,'$.request.ownerId')=m.owner_id
       LIMIT 2`,
      )
      .bind(ownerId, sessionId, operationId, operationId)
      .all<{
        state: string;
        questions: number;
        sent_at: string | null;
        settled_at: string | null;
        charged_cost_micros: number | null;
        attempt_id: string;
        model_state: string;
        budget_request_hash: string;
        budget_binding: string;
        reserved_cost_micros: number;
        budget_request: string;
        model_result: string | null;
        model_result_hash: string | null;
        payload_hash: string;
        fingerprint: string;
        result_attempt: string | null;
        result_operation: string | null;
        result_payload: string | null;
        budget_hash: string;
        budget_fingerprint: string;
        accounting: string | null;
        billing: string | null;
      }>();
    if (!rows.success) return unknown;
    if (attempt && !rows.results.length) {
      // Rejection before claim has no model/usage pair. Absence alone is
      // never proof. Require an immutable pre-dispatch rejection as well.
      const rejected = await this.db
        .prepare(
          `SELECT 1 AS proven FROM private_learning_operations o
        WHERE o.owner_id=? AND o.session_id=? AND o.operation_id=?
        AND (o.route='grade.unsent' OR (o.route='grade.failure' AND json_extract(evidence,'$.session.job.failureCode') IN ('USAGE_LIMIT','DAY_CHANGED')))
        AND json_extract(evidence,'$.session.job.attemptId')=?
        AND json_extract(evidence,'$.session.job.delivery')='not_sent'
        AND NOT EXISTS (SELECT 1 FROM private_learning_model_calls WHERE attempt_id=?)
        AND NOT EXISTS (SELECT 1 FROM ai_daily_usage WHERE attempt_id=? AND (state!='prepared' OR sent_at IS NOT NULL))`,
        )
        .bind(
          ownerId,
          sessionId,
          operationId,
          attempt.attemptId,
          attempt.attemptId,
          attempt.attemptId,
        )
        .first();
      return rejected
        ? { delivery: "not_sent", accounting: "none", questions: 0 }
        : unknown;
    }
    if (rows.results.length !== 1) return unknown;
    const row = rows.results[0];
    // The version, account and attempt must agree across both immutable
    // records. A dispatch claim or the current day's balance is insufficient.
    if (
      attempt &&
      (!row.budget_request ||
        !row.model_result ||
        // D1DailyUsage hashes the full reservation envelope, including the
        // original binding string. Do not initialize the ledger on a GET.
        (await requestHash({
          principalKey: "native:" + ownerId,
          attemptId: row.attempt_id,
          requestHash: await requestHash(JSON.parse(row.budget_request)),
          purpose: "practice",
          questions: row.questions,
          reservedCostMicros: row.reserved_cost_micros,
          budgetBinding: row.budget_binding,
        } satisfies import("../intake/daily-usage").DailyUsageRequest)) !==
          row.budget_request_hash ||
        (await requestHash(JSON.parse(row.model_result))) !==
          row.model_result_hash ||
        row.attempt_id !== attempt.attemptId ||
        row.payload_hash !== attempt.requestHash ||
        row.budget_hash !== attempt.requestHash ||
        row.fingerprint !== attempt.fingerprint ||
        row.budget_fingerprint !== attempt.fingerprint ||
        row.questions !== 1 ||
        row.result_attempt !== attempt.attemptId ||
        row.result_operation !== operationId ||
        row.result_payload !== attempt.requestHash ||
        !row.settled_at ||
        (row.billing === "not_sent" &&
          (row.model_state !== "complete" ||
            (row.charged_cost_micros ?? 0) !== 0)) ||
        (row.billing === "reported" &&
          (row.state !== "settled" || row.model_state !== "complete")))
    )
      return unknown;
    if (row.state === "not_sent" && !row.sent_at && row.billing === "not_sent")
      return { delivery: "not_sent", accounting: "none", questions: 0 };
    if (!row.sent_at || !Number.isInteger(row.questions) || row.questions < 0)
      return unknown;
    const accounting =
      row.accounting === "external"
        ? "external"
        : row.accounting === null &&
            row.state === "settled" &&
            row.charged_cost_micros !== null
          ? "historical"
          : "unknown";
    // sent_at marks a dispatch claim. Only a response proves delivery.
    return {
      delivery: row.billing === "reported" ? "answered" : "unknown",
      accounting,
      questions: row.questions,
    };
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
  async operationSnapshot(
    ownerId: string,
    route: string,
    operationId: string,
  ): Promise<LearningSession | null> {
    owner(ownerId);
    if (!text.safeParse(route).success || !uuid.safeParse(operationId).success)
      throw new LearningError("INVALID_INPUT");
    try {
      const op = await this.storedOperation(ownerId, route, operationId);
      if (!op) return null;
      await this.readback(op, false);
      return structuredClone(op.evidence.session);
    } catch (error) {
      if (error instanceof LearningError && error.code === "NOT_FOUND")
        throw error;
      throw unavailable();
    }
  }
  private async validate(plan: CommitPlan): Promise<CommitPlan> {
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
      plan.backgroundExecution &&
      (plan.route !== "grade" || session.data.job?.state !== "queued")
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
    if (plan.reviewTaskCompletion) {
      const value = plan.reviewTaskCompletion;
      if (
        !session.data.reviewBasis ||
        !["save", "grade"].includes(plan.route) ||
        (plan.route === "save" &&
          session.data.answers.at(-1)?.kind !== "dont_know") ||
        (plan.route === "grade" && session.data.job?.state !== "queued") ||
        (value.expectedPayload !== null &&
          typeof value.expectedPayload !== "string") ||
        (value.nextPayload !== null && typeof value.nextPayload !== "string") ||
        (value.receiptPayload !== null &&
          typeof value.receiptPayload !== "string")
      )
        throw new LearningError("INVALID_INPUT");
      try {
        const expected = await prepareReviewTaskCompletion(
          plan.ownerId,
          {
            payload: value.expectedPayload,
            state: {
              version: 1,
              ownerId: plan.ownerId,
              tasks: [],
              legacyPending: 0,
              updatedAt: null,
            },
          },
          session.data.source.selection,
          session.data.reviewBasis,
          plan.operationId,
          session.data.updatedAt,
          session.data.reviewLegacyTask,
          value.legacyReceiptPayload,
        );
        if (
          session.data.reviewLegacyTask &&
          (typeof value.legacyReceiptPayload !== "string" ||
            (await bytesHash(
              new TextEncoder().encode(value.legacyReceiptPayload),
            )) !== session.data.reviewLegacyTask.receiptDigest)
        )
          throw new LearningError("INVALID_INPUT");
        if (json(value) !== json(expected))
          throw new LearningError("INVALID_INPUT");
      } catch {
        throw new LearningError("INVALID_INPUT");
      }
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
    const plan = await this.validate(input),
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
      ...(plan.backgroundExecution
        ? { mastery: { followupExecution: "background-v1" as const } }
        : {}),
    };
    const payload = json(session),
      receiptPayload = json(receipt),
      evidencePayload = json(evidence);
    const task = plan.reviewTaskCompletion;
    const taskStateId = "site-tasks:" + plan.ownerId;
    const taskReceiptId =
      "site-task-op:" + plan.ownerId + ":" + plan.operationId.toLowerCase();
    const taskWrites: SqlCheck[] = task
      ? [
          checkpoint(
            "(SELECT payload FROM workbench_snapshot WHERE id=?) IS ?",
            [taskStateId, task.expectedPayload],
          ),
        ]
      : [];
    if (task && session.reviewLegacyTask && session.reviewBasis) {
      taskWrites.unshift(
        checkpoint("(SELECT payload FROM workbench_snapshot WHERE id=?) IS ?", [
          "site-task-op:" + plan.ownerId + ":" + session.reviewBasis.answerId,
          task.legacyReceiptPayload!,
        ]),
      );
    }
    if (task?.nextPayload !== null && task?.nextPayload !== undefined) {
      taskWrites.push(
        {
          sql: "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=? AND NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)",
          bindings: [
            task.nextPayload,
            taskStateId,
            task.expectedPayload,
            taskReceiptId,
          ],
        },
        checkpoint("changes()=1", []),
        {
          sql: "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
          bindings: [taskReceiptId, task.receiptPayload],
        },
        checkpoint("changes()=1", []),
      );
    }
    const statements: SqlCheck[] = [
      ...plan.checks,
      ...taskWrites,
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
      if (plan.reviewTaskCompletion) {
        const taskState = await this.db
          .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind("site-tasks:" + plan.ownerId)
          .first<{ payload: string }>();
        if (
          (taskState?.payload ?? null) !==
          plan.reviewTaskCompletion.expectedPayload
        )
          throw new LearningError("REVISION_CONFLICT", 409);
      }
      if (
        current?.revision !== plan.expectedRevision &&
        !(current === null && plan.expectedRevision === null)
      )
        throw new LearningError("REVISION_CONFLICT", 409);
      throw unavailable();
    }
    try {
      if (
        [
          "save",
          "grade",
          "grade.claim",
          "grade.validated",
          "grade.complete",
        ].includes(plan.route)
      ) {
        // The write transaction has already asserted the exact operation and
        // session rows. A single joined read observes both in one SQLite
        // snapshot, retaining the same exact-byte and decoded-session checks
        // without three sequential database round trips for these writes.
        const row = await timeLearning("db_read", () =>
          this.db
            .prepare(
              `SELECT s.owner_id,s.session_id,s.revision,s.state,s.created_at,s.updated_at,s.payload,
            o.receipt AS operation_receipt,o.evidence AS operation_evidence
            FROM private_learning_operations o
            JOIN private_learning_sessions s ON s.owner_id=o.owner_id AND s.session_id=o.session_id
            WHERE o.owner_id=? AND o.route=? AND o.operation_id=? AND o.request_hash=?
              AND o.session_id=? AND o.revision=? AND json_extract(s.payload,'$.erased') IS NOT 1`,
            )
            .bind(
              plan.ownerId,
              plan.route,
              plan.operationId,
              plan.requestHash,
              session.sessionId,
              session.revision,
            )
            .first<
              SessionRow & {
                operation_receipt: string;
                operation_evidence: string;
              }
            >(),
        );
        if (
          !row ||
          row.operation_receipt !== receiptPayload ||
          row.operation_evidence !== evidencePayload ||
          json(this.decodeSession(row)) !== json(session)
        )
          throw unavailable();
        return { receipt, applied: true };
      }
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
