import { z } from "zod";
import { verifiedOriginalResponse } from "../private-file-cache";
import {
  sha256,
  uuid,
  uploadMediaSchema,
  sourceUnitSchema,
  type BodyReaderPort,
  type BodyTarget,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import { account, bytesHash, validId } from "../../lib/intake/primitives";
import { validateCourseIdentity } from "../../lib/materials/courses";
import type { PersonalOriginal } from "../../lib/materials/display";
import type {
  MaterialReadRepository,
  PrivateStorage,
  StoredOriginal,
  StoredReceipt,
  StoredVersion,
} from "../intake/ports";
import {
  largeOriginalIsolation,
  R2LargeUploadStorage,
} from "../intake/large-upload-storage";

const revision = z.string().min(1).max(120);
const instant = z.string().datetime({ offset: true });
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
const receiptSchema = z
  .object({
    receiptId: uuid,
    intakeId: uuid,
    accountId: uuid,
    serverSha256: sha256,
    byteLength: z.number().int().min(1).max(100_000_000),
    originalId: uuid,
    verifiedAt: instant,
    materialVersionId: uuid.nullable(),
    committedAt: instant.nullable(),
    revokedAt: instant.nullable(),
  })
  .strict();
// Reads are idempotent and bound to one immutable object version. Retry only
// a failed read, never a failed proof, permission denial or a cancelled stream.
async function storageRead<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  timeout = 15_000,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, timeout);
    try {
      return await Promise.race([
        read(controller.signal),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener(
            "abort",
            () => reject(new IntakeError("UNAVAILABLE", 503, true)),
            { once: true },
          ),
        ),
      ]);
    } catch (error) {
      if (
        attempt ||
        signal?.aborted ||
        (error instanceof IntakeError && error.code !== "UNAVAILABLE")
      )
        throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }
}

export class MaterialService {
  readonly bodyReader: BodyReaderPort;
  constructor(
    private readonly repository: MaterialReadRepository,
    private readonly storage: PrivateStorage,
    private readonly largeStorage?: R2LargeUploadStorage,
  ) {
    this.bodyReader = {
      describe: (kind, id, page) => this.describe(kind, id, page),
      read: (target) => this.readAuditedTarget(target),
    };
  }

  async listCourses(principal: TrustedPrincipal) {
    const ownerId = account(principal);
    try {
      const courses = (await this.repository.courses(ownerId)).map(
        validateCourseIdentity,
      );
      if (
        new Set(courses.map((course) => course.courseId)).size !==
        courses.length
      )
        throw new Error("INVALID_CATALOG");
      return courses;
    } catch {
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
  }

  private async version(id: string): Promise<StoredVersion> {
    validId(id);
    const stored = await this.repository.version(id);
    if (!stored) throw new IntakeError("NOT_FOUND", 404);
    if (
      !versionSchema.safeParse(stored.version).success ||
      stored.version.materialVersionId !== id
    )
      throw new IntakeError("UNAVAILABLE", 503);
    return {
      ...stored,
      version: { ...stored.version },
      initial: stored.initial ? structuredClone(stored.initial) : null,
    };
  }

  private async originalMetadata(id: string): Promise<StoredOriginal | null> {
    const original = await this.repository.original(id);
    if (!original) return null;
    const parsed = originalSchema.safeParse(original);
    if (!parsed.success || parsed.data.original.originalId !== id)
      throw new IntakeError("UNAVAILABLE", 503);
    return parsed.data;
  }

  private async verifiedUpload(
    ownerId: string,
    stored: StoredVersion,
  ): Promise<
    { receipt: StoredReceipt; original: StoredOriginal } | "unavailable"
  > {
    const version = stored.version;
    const raw = await this.repository.receipt(
      ownerId,
      version.materialVersionId,
    );
    const parsed = receiptSchema.safeParse(raw);
    if (!parsed.success) return "unavailable";
    const receipt: StoredReceipt = parsed.data;
    if (
      receipt.accountId !== ownerId ||
      receipt.revokedAt ||
      !receipt.committedAt ||
      Date.parse(receipt.verifiedAt) > Date.parse(receipt.committedAt)
    )
      return "unavailable";
    if (
      receipt.materialVersionId !== version.materialVersionId ||
      receipt.serverSha256 !== version.serverSha256 ||
      receipt.byteLength !== version.byteLength
    )
      return "unavailable";
    const original = await this.originalMetadata(receipt.originalId);
    if (!original) return "unavailable";
    if (
      original.original.ownerId !== ownerId ||
      original.intakeId !== receipt.intakeId ||
      original.original.serverSha256 !== receipt.serverSha256 ||
      original.mediaType !== version.mediaType
    )
      return "unavailable";
    return { receipt, original };
  }

  // Local server integration hook; no new route or public MaterialPort DTO.
  // The caller must keep this descriptor in the authenticated user's page only.
  async personalOriginal(
    principal: TrustedPrincipal,
    materialVersionId: string,
  ): Promise<PersonalOriginal | null> {
    const ownerId = account(principal);
    validId(materialVersionId);
    if (!(await this.repository.receipt(ownerId, materialVersionId)))
      return null;
    const upload = await this.verifiedUpload(
      ownerId,
      await this.version(materialVersionId),
    );
    return typeof upload === "string"
      ? null
      : {
          materialVersionId,
          receiptId: upload.receipt.receiptId,
          originalId: upload.original.original.originalId,
        };
  }

  async original(
    principal: TrustedPrincipal,
    originalId: string,
  ): Promise<Response> {
    const ownerId = account(principal);
    validId(originalId);
    const original = await this.originalMetadata(originalId);
    if (!original || original.original.ownerId !== ownerId)
      throw new IntakeError("NOT_FOUND", 404);
    if (
      this.repository.originalAvailable &&
      !(await this.repository.originalAvailable(ownerId, originalId))
    )
      throw new IntakeError("NOT_FOUND", 404);
    const response = await this.readOriginal(original);
    if (
      this.repository.originalAvailable &&
      !(await this.repository.originalAvailable(ownerId, originalId))
    )
      throw new IntakeError("NOT_FOUND", 404);
    return response;
  }

  private async readOriginal(original: StoredOriginal): Promise<Response> {
    if (this.largeStorage) {
      const isolation = largeOriginalIsolation(original.original);
      const storage = this.largeStorage;
      const length = await storageRead(() =>
        storage.originalLength(
          original.original.ownerId,
          original.original.originalId,
          isolation.isolated,
        ),
      );
      if (length === null) throw new IntakeError("RECLAIMED", 410);
      if (
        isolation.isolated ||
        length > 20 * 1024 * 1024 ||
        (length > 8 * 1024 * 1024 &&
          ["image/png", "image/jpeg"].includes(original.mediaType))
      ) {
        const source = {
          ownerId: original.original.ownerId,
          originalId: original.original.originalId,
          byteLength: length,
          serverSha256: original.original.serverSha256,
          ...isolation,
        };
        const proof = await storageRead(
          (signal) => storage.verifyOriginal(source, signal),
          undefined,
          45_000,
        );
        if (!proof) throw new IntakeError("UNAVAILABLE", 503);
        return verifiedOriginalResponse(
          {
            size: length,
            seekable: true,
            sha256: source.serverSha256,
            read: (offset, count, signal) =>
              storageRead(
                (attempt) =>
                  storage.readOriginalRange(
                    source,
                    proof,
                    offset,
                    count,
                    attempt,
                  ),
                signal,
              ),
          },
          original.mediaType,
        );
      }
    }
    const storedBytes = await storageRead(() =>
      this.storage.get(original.original.privateStorageKey),
    );
    if (!storedBytes) throw new IntakeError("RECLAIMED", 410);
    if (
      !(storedBytes instanceof Uint8Array) ||
      storedBytes.length === 0 ||
      storedBytes.length > 20 * 1024 * 1024
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const bytes = Uint8Array.from(storedBytes);
    if ((await bytesHash(bytes)) !== original.original.serverSha256)
      throw new IntakeError("UNAVAILABLE", 503);
    return verifiedOriginalResponse(
      {
        size: bytes.byteLength,
        seekable: false,
        sha256: original.original.serverSha256,
        read: async (offset, count) => bytes.subarray(offset, offset + count),
      },
      original.mediaType,
    );
  }

  private async describe(
    kind: BodyTarget["kind"],
    id: string,
    page: number | null,
  ): Promise<BodyTarget | null> {
    validId(id);
    if (kind === "material_original" && page === null) {
      const stored = await this.originalMetadata(id);
      return stored
        ? {
            kind,
            resourceId: id,
            ownerId: stored.original.ownerId,
            revision: stored.revision,
            page: null,
          }
        : null;
    }
    return null;
  }

  // Only A's durable-audit workflow registers this port. Fresh metadata and
  // revision matching prevent an audited target being swapped before reading.
  private async readAuditedTarget(target: BodyTarget): Promise<Response> {
    const current = await this.describe(
      target.kind,
      target.resourceId,
      target.page,
    );
    if (
      !current ||
      current.ownerId !== target.ownerId ||
      current.revision !== target.revision ||
      current.page !== target.page ||
      current.kind !== target.kind
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    if (current.kind === "material_original") {
      const original = await this.originalMetadata(current.resourceId);
      if (
        !original ||
        original.revision !== current.revision ||
        original.original.ownerId !== current.ownerId
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      return this.readOriginal(original);
    }
    throw new IntakeError("NOT_FOUND", 404);
  }
}
