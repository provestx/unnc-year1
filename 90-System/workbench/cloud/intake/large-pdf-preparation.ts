import { IntakeError } from "../../lib/intake/errors";
import { bytesHash, requestHash } from "../../lib/intake/primitives";
import type { IntakeRecord, PrivateStorage } from "./ports";
import type { IntakeRepository, Statement } from "./repository";
import { createVisualBatchState } from "./visual-batch-state";

type Visual = {
  page: number;
  sha256: string;
  byteLength: number;
  mediaType: "image/jpeg";
};

// A preparation attempt is always scoped to a server-owned parsing record and
// its current authority checks. Persisted pages can be replayed only if their
// bytes and the newly rendered content still match their immutable descriptor.
export class LargePdfPreparationWriter {
  private sealedSourceHash: string | undefined;
  constructor(
    private current: IntakeRecord,
    private readonly repository: IntakeRepository,
    private readonly storage: PrivateStorage,
    private readonly checks: readonly Statement[],
    private readonly originalVersion: string,
    private readonly reclaimOwnerDerived?: (
      ownerId: string,
      neededBytes: number,
    ) => Promise<void>,
  ) {}
  get record(): IntakeRecord {
    return this.current;
  }
  private next(): IntakeRecord {
    const next = structuredClone(this.current);
    next.status.revision = crypto.randomUUID();
    next.touchedAt = new Date().toISOString();
    return next;
  }
  async append(image: Visual, bytes: Uint8Array): Promise<void> {
    const previous = this.current,
      preparation = previous.largePdfPreparation;
    this.sealedSourceHash ??= await requestHash(previous.pages);
    const sourceHash = this.sealedSourceHash;
    if (
      previous.status.state !== "parsing" ||
      !previous.pages.length ||
      previous.pages.length > 2000 ||
      image.page < 1 ||
      image.page > previous.pages.length ||
      image.mediaType !== "image/jpeg" ||
      image.byteLength !== bytes.length ||
      bytes.length < 1 ||
      bytes.length > 250_000 ||
      (await bytesHash(bytes)) !== image.sha256 ||
      !this.originalVersion ||
      this.originalVersion.length > 200 ||
      (preparation &&
        (preparation.state !== "collecting" ||
          preparation.originalVersion !== this.originalVersion ||
          preparation.originalSha256 !== previous.original.serverSha256 ||
          preparation.sourceHash !== sourceHash))
    )
      throw new IntakeError("INVALID_INPUT");
    const old = preparation?.images[image.page - 1];
    if (old) {
      const saved = await this.storage.get(old.privateRef);
      if (
        old.page !== image.page ||
        old.sha256 !== image.sha256 ||
        old.byteLength !== image.byteLength ||
        old.mediaType !== image.mediaType ||
        !saved ||
        saved.length !== image.byteLength ||
        (await bytesHash(saved)) !== image.sha256
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      return;
    }
    if (
      image.page !== (preparation?.images.length ?? 0) + 1 ||
      (preparation?.images.reduce((sum, item) => sum + item.byteLength, 0) ??
        0) +
        bytes.length >
        32 * 1024 * 1024
    )
      throw new IntakeError("INVALID_INPUT", 413);
    const held = await this.repository.reserveLargePdfDerivedPage(
      previous,
      image.page,
      image.sha256,
      bytes.length,
      sourceHash,
      this.originalVersion,
      this.checks,
      this.reclaimOwnerDerived,
    );
    this.current = held.record;
    await this.storage.put(held.artifact.privateRef, bytes);
    const reserved = this.current;
    const next = this.next();
    const reservations = (
      reserved.largePdfPreparation?.reservations ?? []
    ).filter((item) => item.privateRef !== held.artifact.privateRef);
    next.largePdfPreparation = {
      ...(preparation?.compactOcr ? { compactOcr: true as const } : {}),
      version: 1,
      originalSha256: previous.original.serverSha256,
      originalVersion: this.originalVersion,
      sourceHash,
      state: "collecting",
      images: [
        ...(reserved.largePdfPreparation?.images ?? []),
        { ...image, ...held.artifact },
      ],
      ...(reservations.length ? { reservations } : {}),
    };
    if (
      !(await this.repository.commitLargePdfVisualPage(
        reserved,
        next,
        held.artifact,
        this.checks,
      ))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    this.current = next;
  }
  // Invoke only after the renderer's final bound completion receipt was read.
  async complete(): Promise<IntakeRecord> {
    const previous = this.current,
      preparation = previous.largePdfPreparation;
    if (
      !preparation ||
      preparation.state !== "collecting" ||
      preparation.images.length !== previous.pages.length ||
      preparation.sourceHash !== (await requestHash(previous.pages))
    )
      throw new IntakeError("INVALID_INPUT");
    const next = this.next();
    next.largePdfPreparation = { ...preparation, state: "ready" };
    if (
      !(await this.repository.completeLargePdfVisualPreparation(
        previous,
        next,
        this.checks,
      ))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    this.current = next;
    return next;
  }
}

// Derive the existing fenced model operations only from a completed,
// owner-bound manifest; no page from an interrupted attempt may be planned.
export async function planPreparedLargePdf(
  record: IntakeRecord,
  operationId: string,
  workingRevision: string,
) {
  const preparation = record.largePdfPreparation;
  if (
    !preparation ||
    preparation.version !== 1 ||
    preparation.state !== "ready" ||
    preparation.originalSha256 !== record.original.serverSha256 ||
    record.original.ownerId !== record.ownerId ||
    !preparation.originalVersion ||
    preparation.originalVersion.length > 200 ||
    preparation.sourceHash !== (await requestHash(record.pages)) ||
    preparation.images.length !== record.pages.length ||
    preparation.images.some(
      (image, index) =>
        image.page !== index + 1 ||
        image.privateRef !==
          `visual/${record.ownerId}/${record.status.intakeId}/continuation/${image.page}-${image.sha256}`,
    )
  )
    throw new IntakeError("INVALID_INPUT");
  return createVisualBatchState({
    ...(preparation.compactOcr &&
    record.pages.every((p) => !p.text.trim()) &&
    preparation.images.every((img) => img.byteLength <= 150_000)
      ? { ocrPagesPerBatch: 4 as const }
      : {}),
    ownerId: record.ownerId,
    intakeId: record.status.intakeId,
    parentOperationId: operationId,
    workingRevision,
    originalSha256: record.original.serverSha256,
    sourceHash: preparation.sourceHash,
    originalByteLength: record.byteLength,
    images: preparation.images.map(
      ({ page, sha256, byteLength, mediaType }) => ({
        page,
        sha256,
        byteLength,
        mediaType,
      }),
    ),
  });
}
