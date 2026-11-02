import { z } from "zod";
import { sha256, uuid } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import { requestHash } from "../../lib/intake/primitives";
import type { PrivateOriginalSnapshot } from "./private-source";
import type { Statement } from "../intake/repository";

// This row is independent of material_intakes: existing reports continue to
// resolve the exact parse they used when they were created.
const schema = z
  .object({
    revisionId: uuid,
    ownerId: uuid,
    versionId: uuid,
    receiptId: uuid,
    intakeId: uuid,
    originalId: uuid,
    originalSha256: sha256,
    originalByteLength: z
      .number()
      .int()
      .min(1)
      .max(20 * 1024 * 1024),
    pageCount: z.number().int().min(1).max(2000),
    operationId: uuid,
    grantRevision: z.string().min(1).max(200),
    sourceHash: sha256,
    rowRevision: uuid,
    state: z.enum([
      "preparing",
      "queued",
      "running",
      "unknown",
      "failed",
      "complete",
    ]),
    createdAt: z.string().datetime({ offset: true }),
    workDeadline: z.string().datetime({ offset: true }).nullable(),
    // Opaque checkpoint is bounded and reserved for the visual batch ledger.
    // The caller must validate the ledger and capture before any model send or
    // publication; this repository alone never authorizes either action.
    checkpoint: z.unknown().nullable(),
  })
  .strict();
export type OcrRevision = z.infer<typeof schema>;

export interface OcrRevisionStore {
  create(
    source: PrivateOriginalSnapshot,
    operationId: string,
    revisionId: string,
    now: string,
    grantRevision: string,
    checks?: readonly Statement[],
  ): Promise<OcrRevision | null>;
  read(ownerId: string, revisionId: string): Promise<OcrRevision | null>;
  byOperation(
    ownerId: string,
    operationId: string,
  ): Promise<OcrRevision | null>;
  byVersion(ownerId: string, versionId: string): Promise<OcrRevision | null>;
  checkpoint(
    previous: OcrRevision,
    next: OcrRevision,
    checks?: readonly Statement[],
  ): Promise<boolean>;
}

const transitions: Record<
  OcrRevision["state"],
  readonly OcrRevision["state"][]
> = {
  preparing: ["preparing", "queued", "failed"],
  queued: ["running", "failed"],
  running: ["running", "queued", "unknown", "failed", "complete"],
  unknown: ["running"],
  failed: ["queued"],
  complete: [],
};
const invalid = (): never => {
  throw new IntakeError("INVALID_INPUT", 422);
};
const validate = (value: unknown): OcrRevision => {
  const parsed = schema.safeParse(value);
  if (!parsed.success || JSON.stringify(parsed.data).length > 4 * 1024 * 1024)
    return invalid();
  return parsed.data;
};
export const validateStoredOcrRevision = validate;

export class D1OcrRevisionStore implements OcrRevisionStore {
  constructor(readonly db: D1Database) {}

  private async find(sql: string, ownerId: string, id: string) {
    if (!uuid.safeParse(ownerId).success || !uuid.safeParse(id).success)
      return invalid();
    const row = await this.db
      .prepare(sql)
      .bind(ownerId, id)
      .first<{ payload: string }>();
    return row ? validate(JSON.parse(row.payload)) : null;
  }
  read(ownerId: string, revisionId: string) {
    return this.find(
      "SELECT payload FROM material_ocr_revisions WHERE owner_id=? AND revision_id=?",
      ownerId,
      revisionId,
    );
  }
  byOperation(ownerId: string, operationId: string) {
    return this.find(
      "SELECT payload FROM material_ocr_revisions WHERE owner_id=? AND operation_id=?",
      ownerId,
      operationId,
    );
  }
  byVersion(ownerId: string, versionId: string) {
    return this.find(
      "SELECT payload FROM material_ocr_revisions WHERE owner_id=? AND version_id=?",
      ownerId,
      versionId,
    );
  }
  async create(
    source: PrivateOriginalSnapshot,
    operationId: string,
    revisionId: string,
    now: string,
    grantRevision: string,
    checks: readonly Statement[] = [],
  ) {
    const item = validate({
      revisionId,
      ownerId: source.ownerId,
      versionId: source.version.materialVersionId,
      receiptId: source.receipt.receiptId,
      intakeId: source.row.intakeId,
      originalId: source.original.original.originalId,
      originalSha256: source.original.original.serverSha256,
      originalByteLength: source.receipt.byteLength,
      pageCount: source.version.pageCount,
      operationId,
      grantRevision,
      sourceHash: await requestHash(source.pages),
      rowRevision: crypto.randomUUID(),
      state: "preparing",
      createdAt: now,
      workDeadline: null,
      checkpoint: null,
    });
    if (
      source.version.mediaType !== "application/pdf" ||
      source.pages.some((page) => page.text.trim())
    )
      return invalid();
    // Exact source payloads fence a concurrent archive, revocation or parse
    // change between the authenticated snapshot read and the insert.
    const insert = this.db
      .prepare(
        `INSERT INTO material_ocr_revisions
      (revision_id,owner_id,version_id,receipt_id,intake_id,original_id,original_sha256,operation_id,source_hash,state,row_revision,payload)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (
        SELECT 1 FROM material_upload_receipts r
        JOIN material_versions v ON v.version_id=r.version_id
        JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id
        JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id
        JOIN course_catalog c ON c.course_id=v.course_id
        LEFT JOIN workbench_snapshot s ON s.id='private-course:' || c.course_id
        WHERE r.receipt_id=? AND r.owner_id=? AND r.version_id=? AND r.original_id=? AND r.intake_id=?
        AND r.revoked_at IS NULL AND r.committed_at IS NOT NULL AND r.payload=? AND v.payload=? AND o.payload=?
        AND i.state='committed' AND i.payload=? AND v.server_hash=?
        AND json_extract(o.payload,'$.original.serverSha256')=?
        AND json_extract(r.payload,'$.serverSha256')=?
        AND json_extract(r.payload,'$.byteLength')=? AND json_extract(v.payload,'$.version.pageCount')=?
        AND json_extract(i.payload,'$.pages')=json(?)
        AND c.course_id=? AND c.payload=? AND s.payload IS ?
        AND NOT EXISTS(SELECT 1 FROM material_lifecycle l WHERE l.owner_id=r.owner_id AND l.version_id=r.version_id AND l.state!='active')
        AND (? IS NULL OR EXISTS(SELECT 1 FROM material_lifecycle l WHERE l.owner_id=r.owner_id AND l.version_id=r.version_id AND l.state='active' AND l.revision=?))
      )`,
      )
      .bind(
        item.revisionId,
        item.ownerId,
        item.versionId,
        item.receiptId,
        item.intakeId,
        item.originalId,
        item.originalSha256,
        item.operationId,
        item.sourceHash,
        item.state,
        item.rowRevision,
        JSON.stringify(item),
        item.receiptId,
        item.ownerId,
        item.versionId,
        item.originalId,
        item.intakeId,
        source.row.receiptPayload,
        source.row.versionPayload,
        source.row.originalPayload,
        source.row.intakePayload,
        item.originalSha256,
        item.originalSha256,
        item.originalSha256,
        item.originalByteLength,
        item.pageCount,
        JSON.stringify(source.pages),
        source.row.courseId,
        source.row.coursePayload,
        source.row.scopePayload,
        source.lifecycleRevision,
        source.lifecycleRevision,
      );
    const result = (
      await this.db.batch([
        ...checks.map((check) =>
          this.db
            .prepare(
              `SELECT CASE WHEN ((${check.sql})=1) THEN 1 ELSE json('ocr-authorization-guard-failed') END`,
            )
            .bind(...check.bindings),
        ),
        insert,
      ])
    ).at(-1)!;
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    return result.meta.changes === 1 ? item : null;
  }
  async checkpoint(
    previousInput: OcrRevision,
    nextInput: OcrRevision,
    checks: readonly Statement[] = [],
  ): Promise<boolean> {
    const previous = validate(previousInput),
      next = validate(nextInput);
    const identity = (value: OcrRevision) => ({
      revisionId: value.revisionId,
      ownerId: value.ownerId,
      versionId: value.versionId,
      receiptId: value.receiptId,
      intakeId: value.intakeId,
      originalId: value.originalId,
      originalSha256: value.originalSha256,
      originalByteLength: value.originalByteLength,
      pageCount: value.pageCount,
      operationId: value.operationId,
      grantRevision: value.grantRevision,
      sourceHash: value.sourceHash,
      createdAt: value.createdAt,
    });
    if (
      JSON.stringify(identity(previous)) !== JSON.stringify(identity(next)) ||
      previous.rowRevision === next.rowRevision ||
      (next.state === "running") !== (next.workDeadline !== null) ||
      !transitions[previous.state].includes(next.state)
    )
      return invalid();
    const update = this.db
      .prepare(
        `UPDATE material_ocr_revisions SET state=?,row_revision=?,payload=?
      WHERE owner_id=? AND revision_id=? AND row_revision=? AND payload=?`,
      )
      .bind(
        next.state,
        next.rowRevision,
        JSON.stringify(next),
        previous.ownerId,
        previous.revisionId,
        previous.rowRevision,
        JSON.stringify(previous),
      );
    const result = (
      await this.db.batch([
        ...checks.map((check) =>
          this.db
            .prepare(
              `SELECT CASE WHEN ((${check.sql})=1) THEN 1 ELSE json('ocr-authorization-guard-failed') END`,
            )
            .bind(...check.bindings),
        ),
        update,
      ])
    ).at(-1)!;
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    return result.meta.changes === 1;
  }
}
