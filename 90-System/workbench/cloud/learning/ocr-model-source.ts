import { account, bytesHash, requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { inspectDocument } from "../../lib/intake/parsing";
import { validatedStatus } from "../../lib/intake/status";
import {
  intakeCourseCandidates,
  type DraftInput,
} from "../../lib/intake/validation";
import { readAccountAuthority } from "../access/grants";
import type { PrivateStorage } from "../intake/ports";
import {
  largeOriginalIsolation,
  type R2LargeUploadStorage,
} from "../intake/large-upload-storage";
import { IntakeRepository } from "../intake/repository";
import { resolveVisualBatch } from "../intake/visual-batch-state";
import type { IntakeModelContext } from "../model-domain-bridges";
import { D1OcrRevisionStore } from "./ocr-revision";
import {
  verifyOcrVisualCheckpoint,
  type OcrVisualCheckpoint,
} from "./ocr-visual-state";
import {
  readPrivateOriginalSnapshot,
  privateOriginalSnapshotChecks,
} from "./private-source";

const denied = (): never => {
  throw new IntakeError("FORBIDDEN", 403);
};

// Reconstitutes every input from persisted owner-scoped state; the caller's
// revision ID only selects a candidate and never grants source or spend access.
export async function resolveArchivedOcrModelSource(options: {
  db: D1Database;
  storage: PrivateStorage;
  largeOriginalStorage?: R2LargeUploadStorage;
  input: DraftInput;
  capturedOnly: boolean;
  now: number;
}): Promise<{
  context: IntakeModelContext;
  checks: ReturnType<typeof privateOriginalSnapshotChecks>;
}> {
  const { db, storage, input, capturedOnly, now } = options;
  if (
    !input.archivedOcrRevisionId ||
    !input.visualBatch ||
    input.textBatch ||
    input.generationIntent ||
    input.generateExercises !== true ||
    !input.operationId
  )
    return denied();
  const indexRow = await db
    .prepare(
      "SELECT owner_id ownerId FROM material_ocr_revisions WHERE revision_id=?",
    )
    .bind(input.archivedOcrRevisionId)
    .first<{ ownerId: string }>();
  if (!indexRow) return denied();
  const revision = await new D1OcrRevisionStore(db).read(
    indexRow.ownerId,
    input.archivedOcrRevisionId,
  );
  if (
    !revision ||
    revision.intakeId !== input.intakeId ||
    revision.operationId !== input.visualBatch.parentOperationId ||
    (revision.state !== "running" &&
      !(capturedOnly && revision.state === "unknown")) ||
    (!capturedOnly &&
      (!revision.workDeadline || Date.parse(revision.workDeadline) <= now))
  )
    return denied();
  const state = revision.checkpoint as OcrVisualCheckpoint | null;
  if (
    !state ||
    !state.plan ||
    !(await verifyOcrVisualCheckpoint(revision, state))
  )
    return denied();
  const batch = await resolveVisualBatch(
    state.plan,
    revision.originalByteLength,
    input.visualBatch.index,
    capturedOnly,
  );
  if (batch.operationId !== input.operationId) return denied();
  const authority = await readAccountAuthority(db, revision.ownerId);
  if (
    !authority ||
    authority.principal.grantRevision !== revision.grantRevision
  )
    return denied();
  account(authority.principal, "own:uploads:write");
  const source = await readPrivateOriginalSnapshot(
    db,
    revision.ownerId,
    revision.versionId,
    {
      materialLifecycle: true,
      allowQuestionGeneration: true,
      intakeId: revision.intakeId,
      receiptId: revision.receiptId,
    },
  );
  if (
    !source ||
    source.original.original.originalId !== revision.originalId ||
    source.receipt.serverSha256 !== revision.originalSha256 ||
    source.receipt.byteLength !== revision.originalByteLength ||
    source.version.pageCount !== revision.pageCount ||
    (await requestHash(source.pages)) !== revision.sourceHash ||
    source.pages.some((page) => page.text.trim())
  )
    return denied();
  const ref = source.original.original;
  if (revision.originalByteLength > 20 * 1024 * 1024) {
    if (
      !options.largeOriginalStorage ||
      !(await options.largeOriginalStorage.verifyOriginal({
        ownerId: ref.ownerId,
        originalId: ref.originalId,
        byteLength: revision.originalByteLength,
        serverSha256: revision.originalSha256,
        ...largeOriginalIsolation(ref),
      }))
    )
      return denied();
  } else {
    const original = await storage.get(ref.privateStorageKey);
    if (
      !original ||
      original.length !== revision.originalByteLength ||
      (await bytesHash(original)) !== revision.originalSha256
    )
      return denied();
  }
  const status = validatedStatus(
    JSON.parse(source.row.intakePayload).status,
    revision.ownerId,
    revision.intakeId,
  );
  const pages = batch.images.map((image) => source.pages[image.page - 1]);
  const courses = intakeCourseCandidates(
    await new IntakeRepository(db).courses(revision.ownerId),
  ).courses;
  if (
    pages.some(
      (page, index) => !page || page.page !== batch.images[index].page,
    ) ||
    (await requestHash(pages)) !== (await requestHash(input.extractedPages)) ||
    (await requestHash(status.document ?? null)) !==
      (await requestHash(input.document ?? null)) ||
    (await requestHash(courses)) !== (await requestHash(input.courses))
  )
    return denied();
  const images = await Promise.all(
    batch.images.map(async (expected) => {
      const descriptor = state.images[expected.page - 1];
      if (
        !descriptor ||
        (await requestHash({
          page: descriptor.page,
          sha256: descriptor.sha256,
          byteLength: descriptor.byteLength,
          mediaType: descriptor.mediaType,
        })) !== (await requestHash(expected))
      )
        return denied();
      const artifact = await db
        .prepare(
          "SELECT 1 FROM material_ocr_artifacts WHERE revision_id=? AND owner_id=? AND page=? AND sha256=? AND byte_length=? AND media_type=? AND private_ref=? AND state='staged'",
        )
        .bind(
          revision.revisionId,
          revision.ownerId,
          expected.page,
          expected.sha256,
          expected.byteLength,
          expected.mediaType,
          descriptor.privateRef,
        )
        .first();
      const bytes = await storage.get(descriptor.privateRef);
      if (
        !artifact ||
        !bytes ||
        bytes.length !== expected.byteLength ||
        (await bytesHash(bytes)) !== expected.sha256 ||
        inspectDocument(
          bytes,
          expected.mediaType === "image/png" ? "page.png" : "page.jpg",
        ).mediaType !== expected.mediaType
      )
        return denied();
      return { bytes, mediaType: expected.mediaType };
    }),
  );
  const hash = await requestHash({
    namespace: "unnc-archived-ocr-model-attempt-v1",
    revisionId: revision.revisionId,
    intakeId: revision.intakeId,
    operationId: input.operationId,
    sourceHash: revision.sourceHash,
  });
  const attemptId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const checks = [
    ...privateOriginalSnapshotChecks(source, { materialLifecycle: true }),
    {
      sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_ocr_revisions WHERE owner_id=? AND revision_id=? AND row_revision=? AND payload=?) THEN 1 ELSE 0 END",
      bindings: [
        revision.ownerId,
        revision.revisionId,
        revision.rowRevision,
        JSON.stringify(revision),
      ],
    },
  ];
  return {
    context: {
      actor: authority.principal,
      operationId: input.operationId,
      attemptId,
      originalSha256: revision.originalSha256,
      generateExercises: true,
      visualBatch: true,
      images,
      imagesSha256: await requestHash(batch.images),
      ...(capturedOnly ? { captureLookup: true as const } : {}),
    },
    checks,
  };
}
