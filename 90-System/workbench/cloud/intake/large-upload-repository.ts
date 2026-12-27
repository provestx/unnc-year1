import { IntakeError, UploadResourceError } from "../../lib/intake/errors";
import { uuid } from "../../lib/stage2-contracts";
import {
  claimLargeUploadCompletion,
  claimLargeUploadPart,
  createLargeUploadState,
  markLargeUploadUnknown,
  reconcileUncertainLargeUpload,
  recordLargeUploadCompletion,
  recordLargeUploadPart,
  quarantineRestoredLargeUpload,
  resumeUncertainLargeUploadPart,
  markRestoredUploadRestartRequired,
  recordLargeUploadVerification,
  recordLargeUploadVerificationFailure,
  recordMultipartStarted,
  restartLargeUpload,
  transferWindowMs,
  validateLargeUploadState,
  type LargeUploadState,
} from "./large-upload-state";
import type {
  LargeUploadPart,
  VerifiedLargeUpload,
} from "./large-upload-storage";
import type { Statement } from "./repository";

// This repository persists a server-owned operation; the route must still
// authenticate the principal and check current authorization on every action.
export class D1LargeUploadRepository {
  // Reuse exact bytes only for objects this repository read or wrote.
  // The guarded UPDATE still compares those bytes against the live row.
  private readonly snapshots = new WeakMap<LargeUploadState, string>();
  constructor(
    private readonly db: D1Database,
    private readonly authorizationChecks: (
      ownerId: string,
      courseId: string,
    ) => Promise<readonly Statement[]>,
    private readonly now: () => Date = () => new Date(),
    private readonly beforeDispatch?: () => void,
    // Only the intake assembly owns queue capacity. Offline restore stores
    // have no intake schema and never accept HTTP uploads.
    private readonly admission?: (
      ownerId: string,
      operationId: string,
      now: string,
    ) => Statement,
  ) {}
  tracksDispatch(callback: () => void): boolean {
    return this.beforeDispatch === callback;
  }

  private async guardedWrite(
    ownerId: string,
    courseId: string,
    write: D1PreparedStatement,
    postChecks: readonly Statement[] = [],
  ): Promise<D1Result> {
    const checks = await this.authorizationChecks(ownerId, courseId);
    if (!checks.length) throw new IntakeError("FORBIDDEN", 403);
    const statements = checks.map((check) =>
      this.db
        .prepare(
          `SELECT CASE WHEN ((${check.sql})=1) THEN 1 ELSE json('large-upload-authorization-failed') END`,
        )
        .bind(...check.bindings),
    );
    const post = postChecks.map((check) =>
      this.db
        .prepare(
          `SELECT CASE WHEN ((${check.sql})=1) THEN 1 ELSE json('large-upload-resource-limit') END`,
        )
        .bind(...check.bindings),
    );
    this.beforeDispatch?.();
    const results = await this.db.batch([...statements, write, ...post]);
    const result = results[statements.length];
    if (!result || results.some((entry) => !entry.success))
      throw new IntakeError("UNAVAILABLE", 503, true);
    return result;
  }

  async read(
    ownerId: string,
    operationId: string,
  ): Promise<LargeUploadState | null> {
    if (
      !uuid.safeParse(ownerId).success ||
      !uuid.safeParse(operationId).success
    )
      throw new IntakeError("INVALID_INPUT");
    const row = await this.db
      .prepare(
        "SELECT owner_id,operation_id,request_hash,revision,state,payload FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?",
      )
      .bind(ownerId, operationId)
      .first<{
        owner_id: string;
        operation_id: string;
        request_hash: string;
        revision: string;
        state: string;
        payload: string;
      }>();
    if (!row) return null;
    let value: LargeUploadState;
    try {
      value = validateLargeUploadState(JSON.parse(row.payload));
    } catch {
      throw new IntakeError("UNAVAILABLE", 503);
    }
    if (
      value.ownerId !== row.owner_id ||
      value.operationId !== row.operation_id ||
      value.requestHash !== row.request_hash ||
      value.revision !== row.revision ||
      value.state !== row.state
    )
      throw new IntakeError("UNAVAILABLE", 503);
    this.snapshots.set(value, row.payload);
    return value;
  }

  async create(
    input: Pick<
      LargeUploadState,
      | "ownerId"
      | "operationId"
      | "requestHash"
      | "originalSha256"
      | "byteLength"
      | "filename"
      | "courseId"
      | "extractText"
      | "generateExercises"
      | "reviewBeforeArchive"
    >,
  ): Promise<LargeUploadState> {
    return (await this.createOrRead(input)).state;
  }
  async createOrRead(
    input: Pick<
      LargeUploadState,
      | "ownerId"
      | "operationId"
      | "requestHash"
      | "originalSha256"
      | "byteLength"
      | "filename"
      | "courseId"
      | "extractText"
      | "generateExercises"
      | "reviewBeforeArchive"
    >,
  ): Promise<{ state: LargeUploadState; created: boolean }> {
    const created = createLargeUploadState({
      ...input,
      createdAt: this.now().toISOString(),
    });
    const slot = this.admission?.(
      created.ownerId,
      created.operationId,
      created.createdAt,
    );
    const result = await this.guardedWrite(
      created.ownerId,
      created.courseId,
      this.db
        .prepare(
          `INSERT INTO material_large_upload_operations(owner_id,operation_id,request_hash,revision,state,payload)
           SELECT ?,?,?,?,?,? WHERE (${slot?.sql ?? "SELECT 1"})
           ON CONFLICT(owner_id,operation_id) DO NOTHING`,
        )
        .bind(
          created.ownerId,
          created.operationId,
          created.requestHash,
          created.revision,
          created.state,
          JSON.stringify(created),
          ...(slot?.bindings ?? []),
        ),
    );
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    if (result.meta.changes === 1) return { state: created, created: true };
    const current = await this.read(created.ownerId, created.operationId);
    // An existing operation must still replay (or conflict) at capacity.
    if (!current && slot && result.meta.changes === 0)
      throw new UploadResourceError({
        reason: "ACTIVE_INTAKES",
        stage: "preflight",
      });
    if (
      !current ||
      current.requestHash !== created.requestHash ||
      current.originalSha256 !== created.originalSha256 ||
      current.byteLength !== created.byteLength ||
      current.courseId !== created.courseId ||
      current.filename !== created.filename ||
      current.extractText !== created.extractText ||
      current.generateExercises !== created.generateExercises ||
      current.reviewBeforeArchive !== created.reviewBeforeArchive
    )
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
    return { state: current, created: false };
  }

  // A previously admitted operation can outlive its slot. Reclaim it with
  // the same owner and revision fence as a part claim, before writing R2.
  // Renew in the latter half of the window so an in-flight copy is covered.
  async reserveTransfer(state: LargeUploadState): Promise<LargeUploadState> {
    if (!this.admission || ["published", "failed"].includes(state.state))
      return state;
    const now = this.now();
    if (now.getTime() - Date.parse(state.createdAt) >= 7 * 86400000)
      throw new IntakeError("RECLAIMED", 409);
    if (
      now.getTime() - Date.parse(state.queueReservedAt ?? state.createdAt) <
      transferWindowMs / 2
    )
      return state;
    const queueReservedAt = now.toISOString();
    return this.change(
      state,
      { ...state, queueReservedAt, revision: crypto.randomUUID() },
      this.admission(state.ownerId, state.operationId, queueReservedAt),
    );
  }

  private async change(
    previous: LargeUploadState,
    next: LargeUploadState,
    slot?: Statement,
  ): Promise<LargeUploadState> {
    const old = validateLargeUploadState(previous),
      value = validateLargeUploadState(next);
    if (
      old.ownerId !== value.ownerId ||
      old.operationId !== value.operationId ||
      old.requestHash !== value.requestHash ||
      old.originalSha256 !== value.originalSha256 ||
      old.byteLength !== value.byteLength ||
      old.filename !== value.filename ||
      old.courseId !== value.courseId ||
      old.extractText !== value.extractText ||
      old.generateExercises !== value.generateExercises ||
      old.reviewBeforeArchive !== value.reviewBeforeArchive ||
      old.createdAt !== value.createdAt ||
      old.revision === value.revision
    )
      throw new IntakeError("INVALID_INPUT");
    // Backups preserve payload bytes, including valid JSON key ordering from
    // older writers. Compare the parsed state, but CAS the exact stored bytes.
    const raw =
      this.snapshots.get(previous) ??
      (
        await this.db
          .prepare(
            "SELECT payload FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?",
          )
          .bind(old.ownerId, old.operationId)
          .first<{ payload: string }>()
      )?.payload;
    let stored: LargeUploadState;
    try {
      stored = validateLargeUploadState(JSON.parse(raw ?? ""));
    } catch {
      throw new IntakeError("REVISION_CONFLICT", 409);
    }
    if (JSON.stringify(stored) !== JSON.stringify(old))
      throw new IntakeError("REVISION_CONFLICT", 409);
    const serialized = JSON.stringify(value);
    const result = await this.guardedWrite(
      old.ownerId,
      old.courseId,
      this.db
        .prepare(
          "UPDATE material_large_upload_operations SET revision=?,state=?,payload=? WHERE owner_id=? AND operation_id=? AND request_hash=? AND revision=? AND state=? AND payload=?" +
            (slot ? ` AND (${slot.sql})` : ""),
        )
        .bind(
          value.revision,
          value.state,
          serialized,
          old.ownerId,
          old.operationId,
          old.requestHash,
          old.revision,
          old.state,
          raw,
          ...(slot?.bindings ?? []),
        ),
    );
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    if (slot && result.meta.changes === 0) {
      const current = await this.read(old.ownerId, old.operationId);
      // Another tab can publish between the status read and renewal. Hand the
      // same attempt to the normal receipt check without touching R2 again.
      if (
        old.state === "complete" &&
        current?.state === "published" &&
        current.attemptId === old.attemptId &&
        current.requestHash === old.requestHash
      )
        return current;
      if (current && this.snapshots.get(current) === raw)
        throw new UploadResourceError({
          reason: "ACTIVE_INTAKES",
          stage: "preflight",
        });
    }
    if (result.meta.changes !== 1)
      throw new IntakeError("REVISION_CONFLICT", 409);
    this.snapshots.set(value, serialized);
    return value;
  }

  started(s: LargeUploadState, uploadId: string) {
    return this.change(s, recordMultipartStarted(s, uploadId));
  }
  claimPart(
    s: LargeUploadState,
    part: NonNullable<LargeUploadState["pending"]>,
  ) {
    return this.change(s, claimLargeUploadPart(s, part));
  }
  recordPart(s: LargeUploadState, part: LargeUploadPart) {
    return this.change(s, recordLargeUploadPart(s, part));
  }
  claimCompletion(s: LargeUploadState) {
    return this.change(s, claimLargeUploadCompletion(s));
  }
  completed(s: LargeUploadState) {
    return this.change(s, recordLargeUploadCompletion(s));
  }
  verified(s: LargeUploadState, proof: VerifiedLargeUpload) {
    return this.change(s, recordLargeUploadVerification(s, proof));
  }
  verificationFailed(s: LargeUploadState) {
    return this.change(s, recordLargeUploadVerificationFailure(s));
  }
  unknown(s: LargeUploadState) {
    return this.change(s, markLargeUploadUnknown(s));
  }
  resumePart(s: LargeUploadState) {
    return this.change(s, resumeUncertainLargeUploadPart(s));
  }
  reconcileCompletion(s: LargeUploadState) {
    return this.change(s, reconcileUncertainLargeUpload(s));
  }
  quarantineRestored(s: LargeUploadState) {
    return this.change(s, quarantineRestoredLargeUpload(s));
  }
  requireRestoredRestart(s: LargeUploadState) {
    return this.change(s, markRestoredUploadRestartRequired(s));
  }
  restart(s: LargeUploadState) {
    return this.change(s, restartLargeUpload(s));
  }
}
