import { IntakeError } from "../../lib/intake/errors";
import { uuid } from "../../lib/stage2-contracts";
import {
  claimLargeUploadCompletion,
  claimLargeUploadPart,
  createLargeUploadState,
  markLargeUploadUnknown,
  recordLargeUploadCompletion,
  recordLargeUploadPart,
  quarantineRestoredLargeUpload,
  markRestoredUploadRestartRequired,
  recordLargeUploadVerification,
  recordLargeUploadVerificationFailure,
  recordMultipartStarted,
  restartLargeUpload,
  validateLargeUploadState,
  type LargeUploadState,
} from "./large-upload-state";
import type {
  LargeUploadPart,
  VerifiedLargeUpload,
} from "./large-upload-storage";
import type { Statement } from "./repository";
import { largeUploadReservationSql } from "./large-upload-quota";

// This repository persists a server-owned operation; the route must still
// authenticate the principal and check current authorization on every action.
export class D1LargeUploadRepository {
  constructor(
    private readonly db: D1Database,
    private readonly authorizationChecks: (
      ownerId: string,
      courseId: string,
    ) => Promise<readonly Statement[]>,
    private readonly now: () => Date = () => new Date(),
    private readonly beforeDispatch?: () => void,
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
      | "generateExercises"
      | "reviewBeforeArchive"
    >,
  ): Promise<{ state: LargeUploadState; created: boolean }> {
    const created = createLargeUploadState({
      ...input,
      createdAt: this.now().toISOString(),
    });
    const day = created.createdAt.slice(0, 10) + "T00:00:00.000Z";
    const result = await this.guardedWrite(
      created.ownerId,
      created.courseId,
      this.db
        .prepare(
          "INSERT OR IGNORE INTO material_large_upload_operations(owner_id,operation_id,request_hash,revision,state,payload) VALUES(?,?,?,?,?,?)",
        )
        .bind(
          created.ownerId,
          created.operationId,
          created.requestHash,
          created.revision,
          created.state,
          JSON.stringify(created),
        ),
      [
        {
          sql: `SELECT CASE WHEN changes()=0 OR
          ((SELECT COALESCE(sum(CASE WHEN json_extract(payload,'$.uploadedAt')>=? THEN COALESCE(json_extract(payload,'$.uploadByteLength'),json_extract(payload,'$.byteLength')) ELSE 0 END + COALESCE((SELECT sum(json_extract(img.value,'$.byteLength')) FROM json_each(payload,'$.visualPreparation.images') img WHERE json_extract(img.value,'$.stagedAt')>=?),0)),0) FROM material_intakes WHERE owner_id=?) +
           (SELECT COALESCE(sum(byte_length),0) FROM material_ocr_artifacts WHERE owner_id=? AND created_at>=?) +
           ${largeUploadReservationSql}) <= 104857600 THEN 1 ELSE 0 END`,
          bindings: [
            day,
            day,
            created.ownerId,
            created.ownerId,
            day,
            created.ownerId,
            day,
          ],
        },
      ],
    );
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    if (result.meta.changes === 1) return { state: created, created: true };
    const current = await this.read(created.ownerId, created.operationId);
    if (
      !current ||
      current.requestHash !== created.requestHash ||
      current.originalSha256 !== created.originalSha256 ||
      current.byteLength !== created.byteLength ||
      current.courseId !== created.courseId ||
      current.filename !== created.filename ||
      current.generateExercises !== created.generateExercises ||
      current.reviewBeforeArchive !== created.reviewBeforeArchive
    )
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
    return { state: current, created: false };
  }

  private async change(
    previous: LargeUploadState,
    next: LargeUploadState,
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
      old.generateExercises !== value.generateExercises ||
      old.reviewBeforeArchive !== value.reviewBeforeArchive ||
      old.createdAt !== value.createdAt ||
      old.revision === value.revision
    )
      throw new IntakeError("INVALID_INPUT");
    // Backups preserve payload bytes, including valid JSON key ordering from
    // older writers. Compare the parsed state, but CAS the exact stored bytes.
    const raw = await this.db
      .prepare(
        "SELECT payload FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?",
      )
      .bind(old.ownerId, old.operationId)
      .first<{ payload: string }>();
    let stored: LargeUploadState;
    try {
      stored = validateLargeUploadState(JSON.parse(raw?.payload ?? ""));
    } catch {
      throw new IntakeError("REVISION_CONFLICT", 409);
    }
    if (JSON.stringify(stored) !== JSON.stringify(old))
      throw new IntakeError("REVISION_CONFLICT", 409);
    const result = await this.guardedWrite(
      old.ownerId,
      old.courseId,
      this.db
        .prepare(
          "UPDATE material_large_upload_operations SET revision=?,state=?,payload=? WHERE owner_id=? AND operation_id=? AND request_hash=? AND revision=? AND state=? AND payload=?",
        )
        .bind(
          value.revision,
          value.state,
          JSON.stringify(value),
          old.ownerId,
          old.operationId,
          old.requestHash,
          old.revision,
          old.state,
          raw!.payload,
        ),
    );
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    if (result.meta.changes !== 1)
      throw new IntakeError("REVISION_CONFLICT", 409);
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
