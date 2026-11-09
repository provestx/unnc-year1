import { z } from "zod";
import {
  sha256,
  uuid,
  uploadMediaSchema,
  sourceUnitSchema,
  type InitialQuestionSet,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  MATERIAL_RETENTION_MS,
  materialLifecycleMutationSchema,
  materialLifecycleReceiptSchema,
  materialLifecycleRequestHash,
  materialLifecycleViewSchema,
  trashCursorSchema,
  type MaterialLifecycleAction,
  type MaterialLifecycleMutation,
  type MaterialLifecyclePort,
  type MaterialLifecycleReceipt,
  type MaterialLifecycleView,
  type TrashCursor,
} from "../../lib/materials/lifecycle";
import { IntakeError } from "../../lib/intake/errors";
import { timeLearning } from "../learning/timing";
import { withLiveIdentityRead } from "../access/inflight-read";
import {
  account,
  bytesHash,
  canonical,
  validId,
} from "../../lib/intake/primitives";
import { initialSetSchema } from "../../lib/learning/domain";
import type { AccessIdentityPort } from "../access/identity";
import type { PrivateStorage } from "../intake/ports";
import {
  largeOriginalIsolation,
  type R2LargeUploadStorage,
} from "../intake/large-upload-storage";

type Statement = {
  sql: string;
  bindings: readonly (string | number | null)[];
};
const instant = z.string().datetime({ offset: true });
const text = z.string().min(1);
const revision = z.string().min(1).max(120);
const versionSchema = z
  .object({
    materialId: uuid,
    materialVersionId: uuid,
    courseId: uuid,
    serverSha256: sha256,
    canonicalSha256: sha256.nullable(),
    byteLength: z.number().int().min(1).max(100_000_000),
    mediaType: uploadMediaSchema,
    sourceUnit: sourceUnitSchema.optional(),
    pageCount: z.number().int().min(1).max(2000),
    revision,
  })
  .strict();
const receiptSchema = z
  .object({
    receiptId: uuid,
    intakeId: uuid,
    accountId: uuid,
    serverSha256: sha256,
    byteLength: z.number().int().min(1).max(100_000_000),
    originalId: uuid,
    verifiedAt: instant,
    materialVersionId: uuid,
    committedAt: instant,
    revokedAt: instant.nullable(),
  })
  .strict();
const originalSchema = z
  .object({
    original: z
      .object({
        originalId: uuid,
        ownerId: uuid,
        serverSha256: sha256,
        privateStorageKey: z.string().min(1).max(500),
      })
      .strict(),
    intakeId: uuid,
    mediaType: uploadMediaSchema,
    revision,
  })
  .strict();
const rawReceiptSchema = z.object({
  receiptId: text,
  ownerId: text,
  intakeId: text,
  originalId: text,
  committedAt: text,
  revokedAt: z.string().nullable(),
  payload: text,
  originalPayload: z.string().nullable(),
  originalOwnerId: z.string().nullable(),
  originalIntakeId: z.string().nullable(),
  originalRevision: z.string().nullable(),
});
type RawReceipt = z.infer<typeof rawReceiptSchema>;
const capturedReceiptSchema = z
  .object({ receiptId: uuid, receiptPayload: text })
  .strict();
const storedSchema = z
  .object({
    ownerId: uuid,
    materialVersionId: uuid,
    revision: uuid,
    state: z.enum(["active", "withdrawn"]),
    withdrawnAt: instant.nullable(),
    retentionUntil: instant.nullable(),
    sharedMaterial: z.enum(["retain", "trash_restore_only"]),
    otherActiveReferences: z.number().int().nonnegative().nullable(),
    receipts: z.array(capturedReceiptSchema).min(1).max(1000),
    serverSha256: sha256,
    byteLength: z.number().int().positive(),
    mediaType: uploadMediaSchema,
  })
  .strict();
type StoredLifecycle = z.infer<typeof storedSchema>;
type LifecycleRow = {
  owner_id: string;
  version_id: string;
  revision: string;
  state: string;
  withdrawn_at: string | null;
  retention_until: string | null;
  payload: string;
};
type Snapshot = {
  versionId: string;
  versionRevision: string;
  versionPayload: string;
  receiptsJson: string;
  version: z.infer<typeof versionSchema>;
  rows: RawReceipt[];
};
type StoredOperation = {
  owner_id: string;
  operation_id: string;
  route: MaterialLifecycleAction;
  request_hash: string;
  version_id: string;
  revision: string;
  receipt: string;
  evidence: string;
};

// Freeze only the acting owner's committed receipts and originals in batch.
const receiptSnapshot = `(SELECT json_group_array(json_object(
  'receiptId',receipt_id,'ownerId',owner_id,'intakeId',intake_id,
  'originalId',original_id,'committedAt',committed_at,'revokedAt',revoked_at,
  'payload',payload,'originalPayload',original_payload,
  'originalOwnerId',original_owner_id,'originalIntakeId',original_intake_id,
  'originalRevision',original_revision
)) FROM (
  SELECT r.*,o.payload original_payload,o.owner_id original_owner_id,
    o.intake_id original_intake_id,o.revision original_revision
  FROM material_upload_receipts r
  LEFT JOIN material_originals o ON o.original_id=r.original_id
  WHERE r.owner_id=? AND r.version_id=v.version_id AND r.committed_at IS NOT NULL
  ORDER BY r.receipt_id LIMIT 1001
))`;
const checkpoint = (
  condition: string,
  bindings: Statement["bindings"],
): Statement => ({
  sql: `SELECT CASE WHEN (${condition}) THEN 1 ELSE json('material-lifecycle-transaction-guard-failed') END`,
  bindings,
});
const unavailable = () => new IntakeError("UNAVAILABLE", 503, true);
function decode<T>(schema: z.ZodType<T>, raw: string): T {
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    throw unavailable();
  }
}

export class MaterialLifecycleService implements MaterialLifecyclePort {
  constructor(
    private readonly options: {
      db: D1Database;
      identity: Pick<AccessIdentityPort, "revalidate" | "transactionChecks">;
      storage: Pick<PrivateStorage, "get">;
      largeOriginalStorage?: R2LargeUploadStorage;
      initialQuestions?: (
        principal: TrustedPrincipal,
        materialVersionId: string,
      ) => Promise<InitialQuestionSet | null>;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    const value = this.options.now?.() ?? new Date();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
      throw unavailable();
    return value;
  }
  private async withdrawalTime(): Promise<string> {
    const applicationTime = this.now().getTime();
    let clock: { databaseNow: string } | null;
    try {
      clock = await this.options.db
        .prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS databaseNow")
        .first<{ databaseNow: string }>();
    } catch {
      throw unavailable();
    }
    const databaseTime = instant.safeParse(clock?.databaseNow);
    if (!databaseTime.success) throw unavailable();
    // A slow application clock may shorten retention; a fast one must never
    // move the withdrawal/expiry beyond the actual database clock.
    return new Date(
      Math.min(applicationTime, Date.parse(databaseTime.data)),
    ).toISOString();
  }
  private async actor(principal: TrustedPrincipal, write = false) {
    const actor = await this.options.identity.revalidate(
      principal,
      write ? "own:uploads:write" : undefined,
    );
    if (account(actor) !== account(principal))
      throw new IntakeError("FORBIDDEN", 403);
    return actor;
  }
  private async batch(statements: readonly Statement[]) {
    const result = await this.options.db.batch(
      statements.map((s) => this.options.db.prepare(s.sql).bind(...s.bindings)),
    );
    if (result.some((r) => !r.success)) throw unavailable();
  }
  private async identityChecks(principal: TrustedPrincipal) {
    const checks = await this.options.identity.transactionChecks(principal);
    if (!checks.length) throw unavailable();
    return checks.map((check) => {
      if (
        !/^\s*SELECT\b/i.test(check.sql) ||
        check.sql.length > 20000 ||
        /;|--|\/\*|\*\//.test(check.sql) ||
        !Array.isArray(check.bindings) ||
        check.bindings.some(
          (b) =>
            b !== null &&
            typeof b !== "string" &&
            (typeof b !== "number" || !Number.isFinite(b)),
        )
      )
        throw unavailable();
      return checkpoint(`(SELECT * FROM (${check.sql}))=1`, check.bindings);
    });
  }
  private view(record: StoredLifecycle): MaterialLifecycleView {
    const now = this.now().getTime();
    return materialLifecycleViewSchema.parse({
      materialVersionId: record.materialVersionId,
      revision: record.revision,
      state: record.state,
      receiptIds: record.receipts.map((r) => r.receiptId),
      withdrawnAt: record.withdrawnAt,
      retentionUntil: record.retentionUntil,
      canRestore:
        record.state === "withdrawn" &&
        now >= Date.parse(record.withdrawnAt!) &&
        now < Date.parse(record.retentionUntil!),
      permanentCleanupRequiresConfirmation: true,
    });
  }
  private decodeRow(row: LifecycleRow): StoredLifecycle {
    const record = decode(storedSchema, row.payload);
    if (
      record.ownerId !== row.owner_id ||
      record.materialVersionId !== row.version_id ||
      record.revision !== row.revision ||
      record.state !== row.state ||
      record.withdrawnAt !== row.withdrawn_at ||
      record.retentionUntil !== row.retention_until ||
      new Set(record.receipts.map((r) => r.receiptId)).size !==
        record.receipts.length
    )
      throw unavailable();
    for (const captured of record.receipts) {
      const receipt = decode(receiptSchema, captured.receiptPayload);
      if (
        receipt.receiptId !== captured.receiptId ||
        receipt.accountId !== record.ownerId ||
        receipt.materialVersionId !== record.materialVersionId ||
        receipt.revokedAt !== null ||
        receipt.serverSha256 !== record.serverSha256 ||
        receipt.byteLength !== record.byteLength
      )
        throw unavailable();
    }
    if (
      record.sharedMaterial === "trash_restore_only" &&
      (record.state !== "withdrawn" || record.otherActiveReferences !== 0)
    )
      throw unavailable();
    this.view(record);
    return record;
  }
  private async row(ownerId: string, versionId: string) {
    const row = await this.options.db
      .prepare(
        "SELECT owner_id,version_id,revision,state,withdrawn_at,retention_until,payload FROM material_lifecycle WHERE owner_id=? AND version_id=?",
      )
      .bind(ownerId, versionId)
      .first<LifecycleRow>();
    return row ? { row, record: this.decodeRow(row) } : null;
  }
  private async snapshot(
    ownerId: string,
    versionId: string,
  ): Promise<Snapshot> {
    const raw = await this.options.db
      .prepare(
        `SELECT v.version_id versionId,v.revision versionRevision,v.payload versionPayload,${receiptSnapshot} receiptsJson FROM material_versions v WHERE v.version_id=?`,
      )
      .bind(ownerId, versionId)
      .first<{
        versionId: string;
        versionRevision: string;
        versionPayload: string;
        receiptsJson: string;
      }>();
    if (!raw) throw new IntakeError("NOT_FOUND", 404);
    const stored = decode(
      z
        .object({
          version: versionSchema,
          title: z.string(),
          manifest: z.unknown(),
          initial: z.unknown().nullable(),
        })
        .strict(),
      raw.versionPayload,
    );
    if (
      stored.version.materialVersionId !== versionId ||
      stored.version.revision !== raw.versionRevision
    )
      throw unavailable();
    const rows = decode(z.array(rawReceiptSchema).max(1000), raw.receiptsJson);
    return { ...raw, version: stored.version, rows };
  }
  private validated(
    row: RawReceipt,
    snapshot: Snapshot,
    revokedAt: string | null,
  ) {
    try {
      const receipt = receiptSchema.parse(JSON.parse(row.payload));
      const original = originalSchema.parse(
        JSON.parse(row.originalPayload ?? "null"),
      );
      if (
        !uuid.safeParse(row.ownerId).success ||
        receipt.receiptId !== row.receiptId ||
        receipt.accountId !== row.ownerId ||
        receipt.intakeId !== row.intakeId ||
        receipt.originalId !== row.originalId ||
        receipt.materialVersionId !== snapshot.versionId ||
        receipt.committedAt !== row.committedAt ||
        receipt.revokedAt !== revokedAt ||
        row.revokedAt !== revokedAt ||
        Date.parse(receipt.verifiedAt) > Date.parse(receipt.committedAt) ||
        receipt.serverSha256 !== snapshot.version.serverSha256 ||
        receipt.byteLength !== snapshot.version.byteLength ||
        original.original.originalId !== row.originalId ||
        original.original.ownerId !== row.ownerId ||
        original.intakeId !== row.intakeId ||
        original.revision !== row.originalRevision ||
        row.originalOwnerId !== row.ownerId ||
        row.originalIntakeId !== row.intakeId ||
        original.original.serverSha256 !== receipt.serverSha256 ||
        original.mediaType !== snapshot.version.mediaType
      )
        return null;
      return { receipt, original };
    } catch {
      return null;
    }
  }
  async read(principal: TrustedPrincipal, materialVersionId: string) {
    const actor = await this.actor(principal);
    validId(materialVersionId);
    const stored = await timeLearning("lifecycle_row", () =>
      this.row(actor.accountId, materialVersionId),
    );
    let view: MaterialLifecycleView;
    if (stored) view = this.view(stored.record);
    else {
      const snapshot = await timeLearning("lifecycle_row", () =>
        this.snapshot(actor.accountId, materialVersionId),
      );
      view = materialLifecycleViewSchema.parse({
        materialVersionId,
        revision: null,
        state: "active",
        receiptIds: snapshot.rows
          .filter(
            (r) =>
              r.ownerId === actor.accountId &&
              this.validated(r, snapshot, null),
          )
          .map((r) => r.receiptId),
        withdrawnAt: null,
        retentionUntil: null,
        canRestore: false,
        permanentCleanupRequiresConfirmation: true,
      });
    }
    if (!view.receiptIds.length) throw new IntakeError("NOT_FOUND", 404);
    let affectedQuestionCount: number | null = null;
    if (view.state === "active" && view.receiptIds.length) {
      let counted = 0;
      try {
        counted = await timeLearning("lifecycle_questions", () =>
          this.readyQuestionCount(actor.accountId, materialVersionId),
        );
      } catch {
        counted = 0;
      }
      // json_array_length only proves a positive length. Zero, null, a
      // non-array, or an old payload still goes through initialQuestions so
      // an unproven source is not guessed as empty.
      if (counted > 0) affectedQuestionCount = counted;
      else
        try {
          const questions = await this.options.initialQuestions?.(
            actor,
            materialVersionId,
          );
          if (questions === null) affectedQuestionCount = 0;
          else {
            const parsed = initialSetSchema.safeParse(questions);
            if (
              parsed.success &&
              parsed.data.materialVersionId === materialVersionId
            )
              affectedQuestionCount = parsed.data.questions.length;
          }
        } catch {
          // An unavailable or unproven source must never be guessed as zero.
        }
    }
    await withLiveIdentityRead(() => this.actor(principal));
    return { ...view, affectedQuestionCount };
  }
  private async readyQuestionCount(ownerId: string, versionId: string) {
    const row = await this.options.db
      .prepare(
        `SELECT CASE
          WHEN json_array_length(i.payload,'$.draft.value.recallQuestions')>0
            THEN json_array_length(i.payload,'$.draft.value.recallQuestions')
          WHEN json_array_length(i.payload,'$.status.generatedQuestions.questions')>0
            THEN json_array_length(i.payload,'$.status.generatedQuestions.questions')
          ELSE 0 END AS n
         FROM material_upload_receipts r
         JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id AND i.state='committed'
         WHERE r.owner_id=? AND r.version_id=? AND r.committed_at IS NOT NULL
           AND NOT EXISTS(SELECT 1 FROM material_lifecycle l
             WHERE l.owner_id=r.owner_id AND l.version_id=r.version_id AND l.state='withdrawn')
         ORDER BY r.committed_at,r.receipt_id LIMIT 1`,
      )
      .bind(ownerId, versionId)
      .first<{ n: number | null }>();
    const intakeCount = Number(row?.n ?? 0);
    if (Number.isInteger(intakeCount) && intakeCount > 0) return intakeCount;
    try {
      const ocr = await this.options.db
        .prepare(
          `SELECT json_array_length(payload,'$.checkpoint.result.draft.recallQuestions') AS n
           FROM material_ocr_revisions
           WHERE owner_id=? AND version_id=? AND state='complete' LIMIT 1`,
        )
        .bind(ownerId, versionId)
        .first<{ n: number | null }>();
      const ocrCount = Number(ocr?.n ?? 0);
      if (Number.isInteger(ocrCount) && ocrCount > 0) return ocrCount;
    } catch {
      /* OCR tables are optional on older local schemas. */
    }
    return 0;
  }
  async listTrash(principal: TrustedPrincipal) {
    const actor = await this.actor(principal);
    const rows = await this.options.db
      .prepare(
        "SELECT owner_id,version_id,revision,state,withdrawn_at,retention_until,payload FROM material_lifecycle WHERE owner_id=? AND state='withdrawn' ORDER BY withdrawn_at DESC,version_id LIMIT 1001",
      )
      .bind(actor.accountId)
      .all<LifecycleRow>();
    if (!rows.success || rows.results.length > 1000) throw unavailable();
    const result = rows.results.map((row) => this.view(this.decodeRow(row)));
    await withLiveIdentityRead(() => this.actor(principal));
    return result;
  }
  async listTrashPage(
    principal: TrustedPrincipal,
    cursor: TrashCursor | null,
    limit: number,
  ) {
    if (
      (cursor !== null && !trashCursorSchema.safeParse(cursor).success) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 20
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const actor = await this.actor(principal);
    const rows = await this.options.db
      .prepare(
        `SELECT owner_id,version_id,revision,state,withdrawn_at,retention_until,payload
       FROM material_lifecycle WHERE owner_id=? AND state='withdrawn'
       ${cursor ? "AND (withdrawn_at<? OR (withdrawn_at=? AND version_id>?))" : ""}
       ORDER BY withdrawn_at DESC,version_id LIMIT ?`,
      )
      .bind(
        actor.accountId,
        ...(cursor
          ? [cursor.withdrawnAt, cursor.withdrawnAt, cursor.materialVersionId]
          : []),
        limit + 1,
      )
      .all<LifecycleRow>();
    if (!rows.success) throw unavailable();
    const materials = rows.results
      .slice(0, limit)
      .map((row) => this.view(this.decodeRow(row)));
    const last = materials.at(-1);
    const nextCursor =
      rows.results.length > limit && last?.withdrawnAt
        ? {
            withdrawnAt: last.withdrawnAt,
            materialVersionId: last.materialVersionId,
          }
        : null;
    await withLiveIdentityRead(() => this.actor(principal));
    return { materials, nextCursor };
  }
  withdraw(principal: TrustedPrincipal, input: MaterialLifecycleMutation) {
    return this.mutate(principal, "withdraw", input);
  }
  restore(principal: TrustedPrincipal, input: MaterialLifecycleMutation) {
    return this.mutate(principal, "restore", input);
  }
  private async operation(ownerId: string, operationId: string) {
    const op = await this.options.db
      .prepare(
        "SELECT owner_id,operation_id,route,request_hash,version_id,revision,receipt,evidence FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
      )
      .bind(ownerId, operationId)
      .first<StoredOperation>();
    if (!op) return null;
    const rawReceipt = JSON.parse(op.receipt);
    // Old immutable receipts may contain retention metadata. Validate it against
    // their captured owner evidence, then project only the current private DTO.
    const legacyEvidence = JSON.parse(op.evidence);
    for (const key of ["sharedMaterial", "otherActiveReferences"]) {
      if (
        Object.hasOwn(rawReceipt.material, key) &&
        rawReceipt.material[key] !== legacyEvidence[key]
      )
        throw unavailable();
      Reflect.deleteProperty(rawReceipt.material, key);
    }
    const receipt = materialLifecycleReceiptSchema.parse(rawReceipt);
    const evidence = this.decodeRow({
      owner_id: op.owner_id,
      version_id: op.version_id,
      revision: op.revision,
      state: receipt.material.state,
      withdrawn_at: receipt.material.withdrawnAt,
      retention_until: receipt.material.retentionUntil,
      payload: op.evidence,
    });
    if (
      op.owner_id !== ownerId ||
      op.operation_id !== operationId ||
      receipt.operationId !== op.operation_id ||
      receipt.requestHash !== op.request_hash ||
      receipt.action !== op.route ||
      receipt.material.materialVersionId !== op.version_id ||
      receipt.material.revision !== op.revision ||
      evidence.ownerId !== ownerId ||
      canonical(receipt.material) !==
        canonical({
          ...this.view(evidence),
          canRestore: receipt.material.canRestore,
        })
    )
      throw unavailable();
    return { op, receipt: { ...receipt, material: this.view(evidence) } };
  }
  private checkReplay(
    op: Awaited<ReturnType<MaterialLifecycleService["operation"]>>,
    action: MaterialLifecycleAction,
    hash: string,
  ) {
    if (op && (op.op.route !== action || op.op.request_hash !== hash))
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
    return op;
  }
  private async replay(
    principal: TrustedPrincipal,
    op: NonNullable<Awaited<ReturnType<MaterialLifecycleService["operation"]>>>,
  ) {
    const checks = await this.identityChecks(principal);
    await this.batch([
      ...checks,
      checkpoint(
        "EXISTS(SELECT 1 FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=? AND request_hash=? AND receipt=? AND evidence=?)",
        [
          op.op.owner_id,
          op.op.operation_id,
          op.op.request_hash,
          op.op.receipt,
          op.op.evidence,
        ],
      ),
    ]);
    await this.actor(principal, true);
    return op.receipt;
  }
  private async mutate(
    principal: TrustedPrincipal,
    action: MaterialLifecycleAction,
    raw: MaterialLifecycleMutation,
  ): Promise<MaterialLifecycleReceipt> {
    const parsed = materialLifecycleMutationSchema.safeParse(raw);
    if (!parsed.success) throw new IntakeError("INVALID_INPUT", 422);
    const input = parsed.data;
    const actor = await this.actor(principal, true);
    const hash = await materialLifecycleRequestHash(
      actor.accountId,
      action,
      input,
    );
    const priorOp = this.checkReplay(
      await this.operation(actor.accountId, input.operationId),
      action,
      hash,
    );
    if (priorOp) return this.replay(principal, priorOp);
    const current = await this.row(actor.accountId, input.materialVersionId);
    if ((current?.record.revision ?? null) !== input.expectedRevision)
      throw new IntakeError("REVISION_CONFLICT", 409);
    if (action === "withdraw" && current?.record.state === "withdrawn")
      throw new IntakeError("REVISION_CONFLICT", 409);
    if (action === "restore" && current?.record.state !== "withdrawn")
      throw new IntakeError("NOT_FOUND", 404);
    const snapshot = await this.snapshot(
      actor.accountId,
      input.materialVersionId,
    );
    const now =
      action === "withdraw"
        ? await this.withdrawalTime()
        : this.now().toISOString();
    const captured: StoredLifecycle["receipts"] = [];
    if (action === "withdraw") {
      for (const row of snapshot.rows) {
        if (row.ownerId !== actor.accountId || row.revokedAt !== null) continue;
        if (!this.validated(row, snapshot, null)) throw unavailable();
        captured.push({
          receiptId: row.receiptId,
          receiptPayload: row.payload,
        });
      }
      if (!captured.length) throw new IntakeError("NOT_FOUND", 404);
    } else {
      const previous = current!.record;
      if (!this.view(previous).canRestore)
        throw new IntakeError("RECLAIMED", 410);
      if (
        previous.serverSha256 !== snapshot.version.serverSha256 ||
        previous.byteLength !== snapshot.version.byteLength ||
        previous.mediaType !== snapshot.version.mediaType
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      for (const saved of previous.receipts) {
        const row = snapshot.rows.find(
          (r) =>
            r.receiptId === saved.receiptId && r.ownerId === actor.accountId,
        );
        const verified =
          row && this.validated(row, snapshot, previous.withdrawnAt);
        if (
          !row ||
          !verified ||
          canonical(JSON.parse(row.payload)) !==
            canonical({
              ...JSON.parse(saved.receiptPayload),
              revokedAt: previous.withdrawnAt,
            })
        )
          throw new IntakeError("REVISION_CONFLICT", 409);
        const ref = verified.original.original;
        if (snapshot.version.byteLength > 20 * 1024 * 1024) {
          if (
            !this.options.largeOriginalStorage ||
            !(await this.options.largeOriginalStorage.verifyOriginal({
              ownerId: ref.ownerId,
              originalId: ref.originalId,
              byteLength: snapshot.version.byteLength,
              serverSha256: snapshot.version.serverSha256,
              ...largeOriginalIsolation(ref),
            }))
          )
            throw new IntakeError("RECLAIMED", 410);
        } else {
          const bytes = await this.options.storage.get(ref.privateStorageKey);
          if (
            !(bytes instanceof Uint8Array) ||
            bytes.byteLength !== snapshot.version.byteLength ||
            (await bytesHash(bytes)) !== snapshot.version.serverSha256
          )
            throw new IntakeError("RECLAIMED", 410);
        }
        captured.push(saved);
      }
    }
    const record: StoredLifecycle = {
      ownerId: actor.accountId,
      materialVersionId: input.materialVersionId,
      revision: crypto.randomUUID(),
      state: action === "withdraw" ? "withdrawn" : "active",
      withdrawnAt: action === "withdraw" ? now : null,
      retentionUntil:
        action === "withdraw"
          ? new Date(Date.parse(now) + MATERIAL_RETENTION_MS).toISOString()
          : null,
      // Historical evidence keeps these fields; personal lifecycle changes
      // neither count other accounts nor authorize permanent cleanup.
      sharedMaterial: "retain",
      otherActiveReferences: 0,
      receipts: captured,
      serverSha256: snapshot.version.serverSha256,
      byteLength: snapshot.version.byteLength,
      mediaType: snapshot.version.mediaType,
    };
    const receipt: MaterialLifecycleReceipt = {
      operationId: input.operationId,
      requestHash: hash,
      action,
      material: this.view(record),
    };
    const checks = await this.identityChecks(principal);
    await this.actor(principal, true);
    if (action === "restore" && !this.view(current!.record).canRestore)
      throw new IntakeError("RECLAIMED", 410);
    const statements: Statement[] = [
      ...checks,
      checkpoint(
        `EXISTS(SELECT 1 FROM material_versions v WHERE v.version_id=? AND v.revision=? AND v.payload=? AND ${receiptSnapshot}=?)`,
        [
          snapshot.versionId,
          snapshot.versionRevision,
          snapshot.versionPayload,
          actor.accountId,
          snapshot.receiptsJson,
        ],
      ),
      current
        ? checkpoint(
            "EXISTS(SELECT 1 FROM material_lifecycle WHERE owner_id=? AND version_id=? AND revision=? AND payload=?)",
            [
              actor.accountId,
              input.materialVersionId,
              current.record.revision,
              current.row.payload,
            ],
          )
        : checkpoint(
            "NOT EXISTS(SELECT 1 FROM material_lifecycle WHERE owner_id=? AND version_id=?)",
            [actor.accountId, input.materialVersionId],
          ),
      ...(action === "restore"
        ? [
            checkpoint(
              "julianday('now')>=julianday(?) AND julianday('now')<julianday(?)",
              [current!.record.withdrawnAt, current!.record.retentionUntil],
            ),
          ]
        : []),
      {
        sql: "INSERT INTO material_lifecycle_operations(owner_id,operation_id,route,request_hash,version_id,revision,receipt,evidence) VALUES(?,?,?,?,?,?,?,?)",
        bindings: [
          actor.accountId,
          input.operationId,
          action,
          hash,
          input.materialVersionId,
          record.revision,
          canonical(receipt),
          canonical(record),
        ],
      },
    ];
    for (const saved of captured) {
      const row = snapshot.rows.find((r) => r.receiptId === saved.receiptId)!;
      const revokedAt = action === "withdraw" ? now : null;
      statements.push(
        {
          sql: "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE receipt_id=? AND owner_id=? AND version_id=? AND revoked_at IS ? AND payload=?",
          bindings: [
            revokedAt,
            revokedAt,
            saved.receiptId,
            actor.accountId,
            input.materialVersionId,
            row.revokedAt,
            row.payload,
          ],
        },
        checkpoint(
          "EXISTS(SELECT 1 FROM material_upload_receipts WHERE receipt_id=? AND owner_id=? AND version_id=? AND revoked_at IS ? AND payload=json_set(?,'$.revokedAt',?))",
          [
            saved.receiptId,
            actor.accountId,
            input.materialVersionId,
            revokedAt,
            row.payload,
            revokedAt,
          ],
        ),
      );
    }
    if (action === "withdraw")
      statements.push(
        checkpoint(
          "NOT EXISTS(SELECT 1 FROM material_upload_receipts WHERE owner_id=? AND version_id=? AND committed_at IS NOT NULL AND revoked_at IS NULL)",
          [actor.accountId, input.materialVersionId],
        ),
      );
    statements.push(
      {
        sql: "INSERT INTO material_lifecycle(owner_id,version_id,revision,state,withdrawn_at,retention_until,payload) VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,version_id) DO UPDATE SET revision=excluded.revision,state=excluded.state,withdrawn_at=excluded.withdrawn_at,retention_until=excluded.retention_until,payload=excluded.payload",
        bindings: [
          actor.accountId,
          input.materialVersionId,
          record.revision,
          record.state,
          record.withdrawnAt,
          record.retentionUntil,
          canonical(record),
        ],
      },
      checkpoint(
        "EXISTS(SELECT 1 FROM material_lifecycle WHERE owner_id=? AND version_id=? AND revision=? AND payload=?)",
        [
          actor.accountId,
          input.materialVersionId,
          record.revision,
          canonical(record),
        ],
      ),
    );
    // Time can advance while D1 executes a long batch. Expiry at the final
    // guard rolls back the already attempted receipt and lifecycle writes.
    statements.push(...checks);
    if (action === "restore")
      statements.push(
        checkpoint(
          "julianday('now')>=julianday(?) AND julianday('now')<julianday(?)",
          [current!.record.withdrawnAt, current!.record.retentionUntil],
        ),
      );
    else
      statements.push(
        checkpoint("julianday(?)<=julianday('now')", [record.withdrawnAt]),
      );
    // A trigger may ignore the operation INSERT without failing the statement.
    // Fence its exact durable evidence before committing any related changes.
    statements.push(
      checkpoint(
        "EXISTS(SELECT 1 FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=? AND route=? AND request_hash=? AND version_id=? AND revision=? AND receipt=? AND evidence=?)",
        [
          actor.accountId,
          input.operationId,
          action,
          hash,
          input.materialVersionId,
          record.revision,
          canonical(receipt),
          canonical(record),
        ],
      ),
    );
    try {
      await this.batch(statements);
    } catch {
      await this.actor(principal, true);
      const replay = this.checkReplay(
        await this.operation(actor.accountId, input.operationId),
        action,
        hash,
      );
      if (replay) return this.replay(principal, replay);
      const next = await this.row(actor.accountId, input.materialVersionId);
      if ((next?.record.revision ?? null) !== input.expectedRevision)
        throw new IntakeError("REVISION_CONFLICT", 409);
      if (action === "restore" && !this.view(current!.record).canRestore)
        throw new IntakeError("RECLAIMED", 410);
      if (action === "restore") {
        const deadline = await this.options.db
          .prepare(
            "SELECT CASE WHEN julianday('now')>=julianday(?) THEN 1 ELSE 0 END expired",
          )
          .bind(current!.record.retentionUntil)
          .first<{ expired: number }>();
        if (deadline?.expired === 1) throw new IntakeError("RECLAIMED", 410);
      }
      if (
        (await this.snapshot(actor.accountId, input.materialVersionId))
          .receiptsJson !== snapshot.receiptsJson
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      throw unavailable();
    }
    await this.actor(principal, true);
    const committed = this.checkReplay(
      await this.operation(actor.accountId, input.operationId),
      action,
      hash,
    );
    if (!committed) throw unavailable();
    return committed.receipt;
  }
}
