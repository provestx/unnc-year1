import { z } from "zod";
import { uuid, sha256 } from "../../lib/stage2-contracts";
import { LearningError, type SqlCheck } from "../../lib/learning/domain";
import {
  defaultReviewPreferences,
  reviewPreferencesSchema,
  type ReviewPreferences,
  type ReviewPreferencesRequest,
} from "../../lib/learning/review-preferences";

const receiptSchema = z
  .object({
    ownerId: uuid,
    operationId: uuid,
    requestHash: sha256,
    preferences: reviewPreferencesSchema.extend({ revision: uuid }),
  })
  .strict();
type Receipt = z.infer<typeof receiptSchema>;
export type ReviewPreferenceReceipt = Receipt;
const unavailable = () => new LearningError("UNAVAILABLE", 503, true);
export class ReviewPreferenceStore {
  constructor(private readonly db: D1Database) {}
  private guarded(checks: readonly SqlCheck[]) {
    if (!checks.length) throw unavailable();
    return checks.map((check) => {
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
          `SELECT CASE WHEN (SELECT * FROM (${check.sql}))=1 THEN 1 ELSE json('review-preference-authority-conflict') END`,
        )
        .bind(...check.bindings);
    });
  }
  private async guardedReceipt(
    ownerId: string,
    operationId: string,
    hash: string,
    checks: readonly SqlCheck[],
  ) {
    try {
      const result = await this.db.batch(this.guarded(checks));
      if (!Array.isArray(result) || result.some((row) => !row.success))
        throw Error();
      const value = await this.receipt(ownerId, operationId, hash);
      if (!value) throw Error();
      return value;
    } catch (error) {
      if (
        error instanceof LearningError &&
        error.code === "IDEMPOTENCY_CONFLICT"
      )
        throw error;
      throw unavailable();
    }
  }
  async read(ownerId: string): Promise<ReviewPreferences> {
    if (!uuid.safeParse(ownerId).success)
      throw new LearningError("FORBIDDEN", 403);
    const row = await this.db
      .prepare(
        "SELECT revision,max_items,max_minutes FROM private_learning_review_preferences WHERE owner_id=?",
      )
      .bind(ownerId)
      .first<{ revision: string; max_items: number; max_minutes: number }>();
    if (!row) return { ...defaultReviewPreferences };
    const parsed = reviewPreferencesSchema.safeParse({
      revision: row.revision,
      maxItems: row.max_items,
      maxMinutes: row.max_minutes,
    });
    if (!parsed.success) throw unavailable();
    return parsed.data;
  }
  private async receipt(
    ownerId: string,
    operationId: string,
    hash: string,
  ): Promise<Receipt | null> {
    const row = await this.db
      .prepare(
        "SELECT request_hash,receipt FROM private_learning_review_preference_ops WHERE owner_id=? AND operation_id=?",
      )
      .bind(ownerId, operationId)
      .first<{ request_hash: string; receipt: string }>();
    if (!row) return null;
    if (row.request_hash !== hash)
      throw new LearningError("IDEMPOTENCY_CONFLICT", 409);
    try {
      const value = receiptSchema.parse(JSON.parse(row.receipt));
      if (
        value.ownerId !== ownerId ||
        value.operationId !== operationId ||
        value.requestHash !== hash
      )
        throw Error();
      return value;
    } catch {
      throw unavailable();
    }
  }
  async write(
    ownerId: string,
    input: ReviewPreferencesRequest,
    hash: string,
    checks: readonly SqlCheck[],
    now: string,
  ): Promise<Receipt> {
    if (
      !uuid.safeParse(ownerId).success ||
      !sha256.safeParse(hash).success ||
      !checks.length
    )
      throw unavailable();
    const prior = await this.receipt(ownerId, input.operationId, hash);
    if (prior)
      return this.guardedReceipt(ownerId, input.operationId, hash, checks);
    const current = await this.read(ownerId);
    if (current.revision !== input.expectedRevision) {
      // A matching operation can commit between the first receipt and state reads.
      const raced = await this.receipt(ownerId, input.operationId, hash);
      if (raced)
        return this.guardedReceipt(ownerId, input.operationId, hash, checks);
      throw new LearningError("REVISION_CONFLICT", 409);
    }
    const revision = crypto.randomUUID();
    const saved: Receipt = {
      ownerId,
      operationId: input.operationId,
      requestHash: hash,
      preferences: {
        revision,
        maxItems: input.maxItems,
        maxMinutes: input.maxMinutes,
      },
    };
    const payload = JSON.stringify(saved);
    const write =
      input.expectedRevision === null
        ? this.db
            .prepare(
              "INSERT INTO private_learning_review_preferences(owner_id,revision,max_items,max_minutes,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(owner_id) DO NOTHING",
            )
            .bind(ownerId, revision, input.maxItems, input.maxMinutes, now)
        : this.db
            .prepare(
              "UPDATE private_learning_review_preferences SET revision=?,max_items=?,max_minutes=?,updated_at=? WHERE owner_id=? AND revision=?",
            )
            .bind(
              revision,
              input.maxItems,
              input.maxMinutes,
              now,
              ownerId,
              input.expectedRevision,
            );
    try {
      const statements = this.guarded(checks);
      statements.push(write);
      statements.push(
        this.db
          .prepare(
            "SELECT CASE WHEN changes()=1 AND EXISTS(SELECT 1 FROM private_learning_review_preferences WHERE owner_id=? AND revision=? AND max_items=? AND max_minutes=?) THEN 1 ELSE json('review-preference-conflict') END",
          )
          .bind(ownerId, revision, input.maxItems, input.maxMinutes),
      );
      statements.push(
        this.db
          .prepare(
            "INSERT INTO private_learning_review_preference_ops(owner_id,operation_id,request_hash,receipt) VALUES(?,?,?,?)",
          )
          .bind(ownerId, input.operationId, hash, payload),
      );
      statements.push(
        this.db
          .prepare(
            "SELECT CASE WHEN changes()=1 AND EXISTS(SELECT 1 FROM private_learning_review_preference_ops WHERE owner_id=? AND operation_id=? AND request_hash=? AND receipt=?) THEN 1 ELSE json('review-preference-receipt-conflict') END",
          )
          .bind(ownerId, input.operationId, hash, payload),
      );
      const result = await this.db.batch(statements);
      if (!Array.isArray(result) || result.some((row) => row.success !== true))
        throw Error();
    } catch {
      const raced = await this.receipt(ownerId, input.operationId, hash);
      if (raced)
        return this.guardedReceipt(ownerId, input.operationId, hash, checks);
      const latest = await this.read(ownerId);
      if (latest.revision !== input.expectedRevision)
        throw new LearningError("REVISION_CONFLICT", 409);
      throw unavailable();
    }
    const confirmed = await this.receipt(ownerId, input.operationId, hash);
    if (!confirmed) throw unavailable();
    return confirmed;
  }
}
