import { account, bytesHash, requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { inspectDocument } from "../../lib/intake/parsing";
import {
  archivedOcrProgressSchema,
  uuid,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import type { PrivateStorage } from "../intake/ports";
import {
  largeOriginalIsolation,
  type R2LargeUploadStorage,
} from "../intake/large-upload-storage";
import type { Statement } from "../intake/repository";
import { largeUploadReservationSql } from "../intake/large-upload-quota";
import { D1OcrRevisionStore, type OcrRevision } from "./ocr-revision";
import {
  createOcrVisualPlan,
  ocrImageRef,
  verifyOcrVisualCheckpoint,
  type OcrVisualCheckpoint,
} from "./ocr-visual-state";
import {
  readPrivateOriginalSnapshot,
  privateOriginalSnapshotChecks,
  type PrivateOriginalSnapshot,
} from "./private-source";

// This service only prepares durable screenshots. It cannot dispatch a model
// or activate a revision. Those actions need their own budget/capture guards.
export class ArchivedOcrPreparation {
  private readonly revisions: D1OcrRevisionStore;
  constructor(
    private readonly options: {
      db: D1Database;
      storage: PrivateStorage;
      materialLifecycle?: boolean;
      largeUploads?: boolean;
      largeOriginalStorage?: R2LargeUploadStorage;
      identityChecks: (
        principal: TrustedPrincipal,
      ) => Promise<readonly Statement[]>;
      now?: () => Date;
    },
  ) {
    this.revisions = new D1OcrRevisionStore(options.db);
  }

  private async source(
    owner: string,
    version: string,
    intakeId?: string,
    receiptId?: string,
  ) {
    const source = await readPrivateOriginalSnapshot(
      this.options.db,
      owner,
      version,
      {
        materialLifecycle: this.options.materialLifecycle,
        allowQuestionGeneration: true,
        intakeId,
        receiptId,
      },
    );
    if (
      !source ||
      source.version.mediaType !== "application/pdf" ||
      source.pages.some((page) => page.text.trim())
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const ref = source.original.original;
    if (source.receipt.byteLength > 20 * 1024 * 1024) {
      if (
        !this.options.largeUploads ||
        !this.options.largeOriginalStorage ||
        !(await this.options.largeOriginalStorage.verifyOriginal({
          ownerId: ref.ownerId,
          originalId: ref.originalId,
          byteLength: source.receipt.byteLength,
          serverSha256: source.receipt.serverSha256,
          ...largeOriginalIsolation(ref),
        }))
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    } else {
      const bytes = await this.options.storage.get(ref.privateStorageKey);
      if (
        !bytes ||
        bytes.length !== source.receipt.byteLength ||
        (await bytesHash(bytes)) !== source.receipt.serverSha256
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    }
    return source;
  }
  private async boundSource(revision: OcrRevision) {
    const source = await this.source(
      revision.ownerId,
      revision.versionId,
      revision.intakeId,
      revision.receiptId,
    );
    if (
      source.original.original.originalId !== revision.originalId ||
      source.receipt.serverSha256 !== revision.originalSha256 ||
      source.receipt.byteLength !== revision.originalByteLength ||
      source.version.pageCount !== revision.pageCount ||
      (await requestHash(source.pages)) !== revision.sourceHash
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    return source;
  }
  async start(
    principal: TrustedPrincipal,
    versionId: string,
    operationId: string,
  ) {
    const owner = account(principal, "own:uploads:write");
    if (
      !uuid.safeParse(versionId).success ||
      !uuid.safeParse(operationId).success
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const existing = await this.revisions.byOperation(owner, operationId);
    if (existing) {
      if (existing.versionId !== versionId)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      if (
        principal.kind !== "account" ||
        existing.grantRevision !== principal.grantRevision
      )
        throw new IntakeError("FORBIDDEN", 403);
      const source = await this.boundSource(existing);
      await this.options.db.batch(
        this.sourceChecks(source, await this.options.identityChecks(principal)),
      );
      return existing;
    }
    const source = await this.source(owner, versionId);
    const checks = await this.options.identityChecks(principal);
    try {
      const created = await this.revisions.create(
        source,
        operationId,
        crypto.randomUUID(),
        (this.options.now?.() ?? new Date()).toISOString(),
        principal.kind === "account" ? principal.grantRevision : "",
        checks,
      );
      if (created) return created;
    } catch (error) {
      const replay = await this.revisions.byOperation(owner, operationId);
      if (replay && replay.versionId === versionId) {
        if (
          principal.kind !== "account" ||
          replay.grantRevision !== principal.grantRevision
        )
          throw new IntakeError("FORBIDDEN", 403);
        const currentSource = await this.boundSource(replay);
        await this.options.db.batch(
          this.sourceChecks(
            currentSource,
            await this.options.identityChecks(principal),
          ),
        );
        return replay;
      }
      if (await this.revisions.byVersion(owner, versionId))
        throw new IntakeError("REVISION_CONFLICT", 409);
      throw error;
    }
    throw new IntakeError("REVISION_CONFLICT", 409);
  }

  async status(
    principal: TrustedPrincipal,
    versionId: string,
  ): Promise<OcrRevision | null> {
    const owner = account(principal, "own:uploads:write");
    if (!uuid.safeParse(versionId).success)
      throw new IntakeError("INVALID_INPUT", 422);
    const source = await this.source(owner, versionId);
    const revision = await this.revisions.byVersion(owner, versionId);
    if (
      revision &&
      (principal.kind !== "account" ||
        revision.grantRevision !== principal.grantRevision)
    )
      throw new IntakeError("FORBIDDEN", 403);
    if (revision) await this.boundSource(revision);
    await this.options.db.batch(
      this.sourceChecks(source, await this.options.identityChecks(principal)),
    );
    return revision;
  }

  async progress(revision: OcrRevision) {
    const state = revision.checkpoint as OcrVisualCheckpoint | null;
    if (state && !(await verifyOcrVisualCheckpoint(revision, state)))
      throw new IntakeError("UNAVAILABLE", 503);
    return archivedOcrProgressSchema.parse({
      revisionId: revision.revisionId,
      operationId: revision.operationId,
      materialVersionId: revision.versionId,
      state: revision.state,
      pageCount: revision.pageCount,
      stagedPages: state?.images.length ?? 0,
      resumable:
        revision.state === "failed" &&
        Boolean(
          state?.plan?.batches.some((batch) => batch.state === "not_sent"),
        ) &&
        !state?.plan?.batches.some((batch) => batch.state === "unknown"),
      ...(revision.state === "complete"
        ? {
            hasQuestions: Boolean(
              (
                state as
                  | (OcrVisualCheckpoint & {
                      result?: { draft?: { recallQuestions?: unknown[] } };
                    })
                  | null
              )?.result?.draft?.recallQuestions?.length,
            ),
          }
        : {}),
    });
  }

  private guard(check: Statement) {
    return this.options.db
      .prepare(
        `SELECT CASE WHEN ((${check.sql})=1) THEN 1 ELSE json('ocr-mutation-guard-failed') END`,
      )
      .bind(...check.bindings);
  }
  private sourceChecks(
    source: PrivateOriginalSnapshot,
    identity: readonly Statement[],
  ) {
    return [
      ...identity,
      ...privateOriginalSnapshotChecks(source, {
        materialLifecycle: this.options.materialLifecycle,
      }),
    ].map((check) => this.guard(check));
  }

  async stagePage(
    principal: TrustedPrincipal,
    revisionId: string,
    page: number,
    bytes: Uint8Array,
  ): Promise<OcrRevision> {
    const owner = account(principal, "own:uploads:write");
    if (
      !uuid.safeParse(revisionId).success ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 2000 ||
      !(bytes instanceof Uint8Array) ||
      !bytes.length ||
      bytes.length > 8 * 1024 * 1024
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const previous = await this.revisions.read(owner, revisionId);
    if (!previous) throw new IntakeError("NOT_FOUND", 404);
    if (
      principal.kind !== "account" ||
      previous.grantRevision !== principal.grantRevision
    )
      throw new IntakeError("FORBIDDEN", 403);
    const source = await this.boundSource(previous);
    const identity = await this.options.identityChecks(principal);
    const media = inspectDocument(
      bytes,
      bytes[0] === 137 ? "page.png" : "page.jpg",
    );
    if (
      !(["image/png", "image/jpeg"] as string[]).includes(media.mediaType) ||
      media.defaultImageDerived
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const image = {
      page,
      sha256: await bytesHash(bytes),
      byteLength: bytes.length,
      mediaType: media.mediaType as "image/png" | "image/jpeg",
    };
    const privateRef = ocrImageRef(previous, image);
    const stagedImage = { ...image, privateRef };
    const state =
      previous.checkpoint === null
        ? {
            version: 1 as const,
            pageCount: previous.pageCount,
            originalByteLength: previous.originalByteLength,
            images: [],
            plan: null,
          }
        : (previous.checkpoint as OcrVisualCheckpoint);
    if (!(await verifyOcrVisualCheckpoint(previous, state)))
      throw new IntakeError("UNAVAILABLE", 503);
    const priorImage = state.images[page - 1];
    if (priorImage) {
      if ((await requestHash(priorImage)) !== (await requestHash(stagedImage)))
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      const priorArtifact = await this.options.db
        .prepare(
          "SELECT 1 FROM material_ocr_artifacts WHERE revision_id=? AND owner_id=? AND page=? AND sha256=? AND byte_length=? AND media_type=? AND private_ref=? AND state='staged'",
        )
        .bind(
          revisionId,
          owner,
          page,
          image.sha256,
          image.byteLength,
          image.mediaType,
          privateRef,
        )
        .first();
      const priorBytes = await this.options.storage.get(privateRef);
      if (
        !priorArtifact ||
        !priorBytes ||
        priorBytes.length !== image.byteLength ||
        (await bytesHash(priorBytes)) !== image.sha256
      )
        throw new IntakeError("UNAVAILABLE", 503, true);
      await this.options.db.batch(this.sourceChecks(source, identity));
      return previous;
    }
    if (
      previous.state !== "preparing" ||
      state.plan ||
      page !== state.images.length + 1 ||
      page > state.pageCount ||
      image.byteLength + previous.originalByteLength >
        (previous.originalByteLength >= 20 * 1024 * 1024
          ? 100 * 1024 * 1024
          : 20 * 1024 * 1024)
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    let checkpoint: OcrVisualCheckpoint = {
      ...state,
      images: [...state.images, stagedImage],
    };
    if (checkpoint.images.length === checkpoint.pageCount)
      checkpoint = await createOcrVisualPlan(previous, checkpoint);
    const now = (this.options.now?.() ?? new Date()).toISOString(),
      day = now.slice(0, 10) + "T00:00:00.000Z";
    const db = this.options.db;
    // Every attempt has a durable, bounded intent before any object write.
    // Identical retries reuse that intent; a different image for a page is rejected.
    const reservation = await db.batch([
      ...this.sourceChecks(source, identity),
      this.guard({
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_ocr_revisions WHERE owner_id=? AND revision_id=? AND row_revision=? AND payload=? AND state='preparing') THEN 1 ELSE 0 END",
        bindings: [
          owner,
          revisionId,
          previous.rowRevision,
          JSON.stringify(previous),
        ],
      }),
      db
        .prepare(
          `INSERT INTO material_ocr_artifacts(revision_id,owner_id,page,sha256,byte_length,media_type,private_ref,state,created_at)
        SELECT ?,?,?,?,?,?,?,'pending',? WHERE
        (SELECT COALESCE(sum(CASE WHEN json_extract(payload,'$.uploadedAt')>=? THEN COALESCE(json_extract(payload,'$.uploadByteLength'),json_extract(payload,'$.byteLength')) ELSE 0 END + COALESCE((SELECT sum(json_extract(img.value,'$.byteLength')) FROM json_each(payload,'$.visualPreparation.images') img WHERE json_extract(img.value,'$.stagedAt')>=?),0)),0) FROM material_intakes WHERE owner_id=?)
        +(SELECT COALESCE(sum(byte_length),0) FROM material_ocr_artifacts WHERE owner_id=? AND created_at>=?)${this.options.largeUploads ? `+${largeUploadReservationSql}` : ""}+?<=104857600
        ON CONFLICT(revision_id,page) DO NOTHING`,
        )
        .bind(
          revisionId,
          owner,
          page,
          image.sha256,
          image.byteLength,
          image.mediaType,
          privateRef,
          now,
          day,
          day,
          owner,
          owner,
          day,
          ...(this.options.largeUploads ? [owner, day] : []),
          image.byteLength,
        ),
    ]);
    const artifact = await db
      .prepare(
        "SELECT owner_id ownerId,sha256,byte_length byteLength,media_type mediaType,private_ref privateRef,state FROM material_ocr_artifacts WHERE revision_id=? AND page=?",
      )
      .bind(revisionId, page)
      .first<{
        ownerId: string;
        sha256: string;
        byteLength: number;
        mediaType: string;
        privateRef: string;
        state: string;
      }>();
    if (!artifact) {
      const write = reservation.at(-1);
      if (write?.success && write.meta.changes === 0)
        throw new IntakeError("USAGE_LIMIT", 429);
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
    if (
      artifact.ownerId !== owner ||
      artifact.sha256 !== image.sha256 ||
      artifact.byteLength !== image.byteLength ||
      artifact.mediaType !== image.mediaType ||
      artifact.privateRef !== privateRef ||
      !["pending", "staged"].includes(artifact.state)
    )
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
    await this.options.storage.put(privateRef, bytes);
    const stored = await this.options.storage.get(privateRef);
    if (
      !stored ||
      stored.length !== image.byteLength ||
      (await bytesHash(stored)) !== image.sha256
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    const next: OcrRevision = {
      ...previous,
      checkpoint,
      state: checkpoint.plan ? "queued" : "preparing",
      rowRevision: crypto.randomUUID(),
    };
    try {
      await db.batch([
        ...this.sourceChecks(source, identity),
        db
          .prepare(
            "UPDATE material_ocr_revisions SET state=?,row_revision=?,payload=? WHERE owner_id=? AND revision_id=? AND row_revision=? AND payload=? AND state='preparing'",
          )
          .bind(
            next.state,
            next.rowRevision,
            JSON.stringify(next),
            owner,
            revisionId,
            previous.rowRevision,
            JSON.stringify(previous),
          ),
        this.guard({
          sql: "SELECT CASE WHEN changes()=1 THEN 1 ELSE 0 END",
          bindings: [],
        }),
        db
          .prepare(
            "UPDATE material_ocr_artifacts SET state='staged' WHERE revision_id=? AND owner_id=? AND page=? AND sha256=? AND byte_length=? AND media_type=? AND private_ref=? AND state IN ('pending','staged')",
          )
          .bind(
            revisionId,
            owner,
            page,
            image.sha256,
            image.byteLength,
            image.mediaType,
            privateRef,
          ),
        this.guard({
          sql: "SELECT CASE WHEN changes()=1 THEN 1 ELSE 0 END",
          bindings: [],
        }),
      ]);
      return next;
    } catch (error) {
      const current = await this.revisions.read(owner, revisionId);
      const committed = current?.checkpoint as
        OcrVisualCheckpoint | null | undefined;
      if (
        current &&
        committed &&
        (await verifyOcrVisualCheckpoint(current, committed)) &&
        committed.images[page - 1] &&
        (await requestHash(committed.images[page - 1])) ===
          (await requestHash(stagedImage))
      ) {
        const currentSource = await this.boundSource(current);
        await db.batch(
          this.sourceChecks(
            currentSource,
            await this.options.identityChecks(principal),
          ),
        );
        return current;
      }
      throw error;
    }
  }
}
