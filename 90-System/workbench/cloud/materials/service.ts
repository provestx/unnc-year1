import { z } from "zod";
import {
  sha256,
  uuid,
  uploadMediaSchema,
  sourceUnitSchema,
  type BodyReaderPort,
  type BodyTarget,
  type CleanManifest,
  type Eligibility,
  type InitialQuestionSet,
  type MaterialPort,
  type MaterialVersion,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import {
  account,
  bytesHash,
  privateResponse,
  requestHash,
  validId,
} from "../../lib/intake/primitives";
import {
  cleanReferenceSha256,
  validateCleanManifest,
} from "../../lib/materials/cleaning";
import { validateCourseIdentity } from "../../lib/materials/courses";
import type { PersonalOriginal } from "../../lib/materials/display";
import type {
  MaterialReadRepository,
  PrivateStorage,
  StoredOriginal,
  StoredReceipt,
  StoredVersion,
} from "../intake/ports";

const revision = z.string().min(1).max(120);
const instant = z.string().datetime({ offset: true });
const versionSchema = z
  .object({
    materialId: uuid,
    materialVersionId: uuid,
    courseId: uuid,
    serverSha256: sha256,
    canonicalSha256: sha256.nullable(),
    byteLength: z
      .number()
      .int()
      .min(1)
      .max(20 * 1024 * 1024),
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
    byteLength: z
      .number()
      .int()
      .min(1)
      .max(20 * 1024 * 1024),
    originalId: uuid,
    verifiedAt: instant,
    materialVersionId: uuid.nullable(),
    committedAt: instant.nullable(),
    revokedAt: instant.nullable(),
  })
  .strict();
const questionSchema = z
  .object({
    setId: uuid,
    materialVersionId: uuid,
    revision,
    provenance: z.enum(["existing_verified", "generated_verified"]),
    questions: z
      .array(
        z
          .object({
            questionId: z.string().min(1).max(120),
            prompt: z.string().min(1).max(4000),
            sources: z
              .array(
                z
                  .object({
                    page: z.number().int().min(1).max(2000),
                    excerptHash: sha256,
                    unit: sourceUnitSchema.optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(20),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export interface QuestionEvidenceVerifier {
  verify(
    version: MaterialVersion,
    manifest: CleanManifest,
    questions: InitialQuestionSet,
  ): Promise<boolean>;
}
export type TrustedQuestionPageEvidence = {
  materialVersionId: string;
  manifestRevision: string;
  page: number;
  cleanPageSha256: string;
  excerptHashes: readonly string[];
};
export type TrustedInitialQuestionEvidence = {
  materialVersionId: string;
  manifestRevision: string;
  questionSetSha256: string;
  pages: readonly TrustedQuestionPageEvidence[];
};
const evidenceSchema = z
  .object({
    materialVersionId: uuid,
    manifestRevision: revision,
    page: z.number().int().min(1).max(2000),
    cleanPageSha256: sha256,
    excerptHashes: z.array(sha256).min(1).max(1000),
  })
  .strict();
const initialEvidenceSchema = z
  .object({
    materialVersionId: uuid,
    manifestRevision: revision,
    questionSetSha256: sha256,
    pages: z.array(evidenceSchema).min(1).max(2000),
  })
  .strict();

// resolve must read server-verified clean-page evidence, never request/model data.
export function questionEvidenceVerifier(
  resolve: (
    materialVersionId: string,
    manifestRevision: string,
  ) => Promise<TrustedInitialQuestionEvidence | null>,
): QuestionEvidenceVerifier {
  return {
    async verify(version, manifest, questions) {
      try {
        validateCleanManifest(manifest, version);
        const proof = initialEvidenceSchema.safeParse(
          await resolve(version.materialVersionId, manifest.revision),
        );
        if (
          !proof.success ||
          proof.data.materialVersionId !== version.materialVersionId ||
          proof.data.manifestRevision !== manifest.revision ||
          proof.data.questionSetSha256 !== (await requestHash(questions))
        )
          return false;
        const verifiedPages = new Map(
          manifest.pages
            .filter((page) => page.state === "verified")
            .map((page) => [
              page.page,
              cleanReferenceSha256(
                page.cleanRef,
                version.materialVersionId,
                manifest.revision,
                page.page,
              ),
            ]),
        );
        const byPage = new Map<number, Set<string>>();
        for (const value of proof.data.pages) {
          const entry = evidenceSchema.safeParse(value);
          if (
            !entry.success ||
            entry.data.materialVersionId !== version.materialVersionId ||
            entry.data.manifestRevision !== manifest.revision ||
            verifiedPages.get(entry.data.page) !== entry.data.cleanPageSha256 ||
            byPage.has(entry.data.page)
          )
            return false;
          byPage.set(entry.data.page, new Set(entry.data.excerptHashes));
        }
        return questions.questions.every((question) =>
          question.sources.every((source) =>
            byPage.get(source.page)?.has(source.excerptHash),
          ),
        );
      } catch {
        return false;
      }
    },
  };
}

export async function selectVerifiedInitialQuestions(
  candidates: readonly unknown[],
  version: MaterialVersion,
  manifest: CleanManifest,
  verifier: QuestionEvidenceVerifier,
): Promise<InitialQuestionSet | null> {
  validateCleanManifest(manifest, version);
  const available = new Set(
    manifest.pages
      .filter((page) => page.state === "verified")
      .map((page) => page.page),
  );
  const safe = candidates.flatMap((candidate) => {
    const result = questionSchema.safeParse(candidate);
    if (
      !result.success ||
      result.data.materialVersionId !== version.materialVersionId ||
      new Set(result.data.questions.map((question) => question.questionId))
        .size !== result.data.questions.length ||
      result.data.questions.some((question) =>
        question.sources.some(
          (source) =>
            !available.has(source.page) ||
            (source.unit ?? "page") !== (version.sourceUnit ?? "page"),
        ),
      )
    )
      return [];
    return [result.data];
  });
  for (const candidate of safe.sort(
    (a, b) =>
      Number(a.provenance !== "existing_verified") -
      Number(b.provenance !== "existing_verified"),
  )) {
    try {
      if (await verifier.verify(version, manifest, candidate)) return candidate;
    } catch {
      // An unavailable verifier cannot make a question set safe.
    }
  }
  return null;
}

export type MaterialServiceOptions = {
  questionEvidence?: QuestionEvidenceVerifier;
  // Metadata only. The integration layer supplies an explicitly verified owner
  // (e.g. the immutable contributor account), without guessing legacy ownership.
  auditOwner?: (materialVersionId: string) => Promise<string | null>;
};
const denyQuestionEvidence: QuestionEvidenceVerifier = {
  async verify() {
    return false;
  },
};

export class MaterialService implements MaterialPort {
  readonly bodyReader: BodyReaderPort;
  constructor(
    private readonly repository: MaterialReadRepository,
    private readonly storage: PrivateStorage,
    private readonly options: MaterialServiceOptions = {},
  ) {
    this.bodyReader = {
      describe: (kind, id, page) => this.describe(kind, id, page),
      read: (target) => this.readAuditedTarget(target),
    };
  }

  async listCourses(principal: TrustedPrincipal) {
    account(principal);
    try {
      const courses = (await this.repository.courses()).map(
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
    const manifest = validateCleanManifest(stored.manifest, stored.version);
    if (stored.version.canonicalSha256 !== null && manifest.state !== "ready")
      throw new IntakeError("UNAVAILABLE", 503);
    return {
      ...stored,
      version: { ...stored.version },
      initial: stored.initial ? structuredClone(stored.initial) : null,
      manifest,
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
    { receipt: StoredReceipt; original: StoredOriginal } | Eligibility["reason"]
  > {
    const version = stored.version;
    const raw = await this.repository.receipt(
      ownerId,
      version.materialVersionId,
    );
    const parsed = receiptSchema.safeParse(raw);
    if (!parsed.success) return "upload_required";
    const receipt: StoredReceipt = parsed.data;
    if (
      receipt.accountId !== ownerId ||
      receipt.revokedAt ||
      !receipt.committedAt ||
      Date.parse(receipt.verifiedAt) > Date.parse(receipt.committedAt)
    )
      return "upload_required";
    if (
      receipt.materialVersionId !== version.materialVersionId ||
      receipt.serverSha256 !== version.serverSha256 ||
      receipt.byteLength !== version.byteLength
    )
      return "version_mismatch";
    const original = await this.originalMetadata(receipt.originalId);
    if (!original) return "reclaimed";
    if (
      original.original.ownerId !== ownerId ||
      original.intakeId !== receipt.intakeId ||
      original.original.serverSha256 !== receipt.serverSha256 ||
      original.mediaType !== version.mediaType
    )
      return "upload_required";
    return { receipt, original };
  }

  private async eligibilityFor(
    ownerId: string,
    stored: StoredVersion,
  ): Promise<Eligibility> {
    const version = stored.version;
    const result: Eligibility = {
      materialVersionId: version.materialVersionId,
      receiptId: null,
      eligible: false,
      reason: "upload_required",
      cleanState: stored.manifest.state,
      availablePages: [],
      initialQuestions:
        stored.manifest.state === "pending" ? "pending" : "unavailable",
    };
    const upload = await this.verifiedUpload(ownerId, stored);
    if (typeof upload === "string") return { ...result, reason: upload };
    const initial = await this.verifiedQuestions(stored);
    return {
      ...result,
      eligible: true,
      reason: "verified_upload",
      receiptId: upload.receipt.receiptId,
      availablePages: stored.manifest.pages
        .filter((page) => page.state === "verified")
        .map((page) => page.page),
      initialQuestions: initial ? "ready" : result.initialQuestions,
    };
  }

  async eligibility(
    principal: TrustedPrincipal,
    materialVersionId: string,
  ): Promise<Eligibility> {
    const ownerId = account(principal);
    return this.eligibilityFor(ownerId, await this.version(materialVersionId));
  }

  // Local server integration hook; no new route or public MaterialPort DTO.
  // The caller must keep this descriptor in the authenticated user's page only.
  async personalOriginal(
    principal: TrustedPrincipal,
    materialVersionId: string,
  ): Promise<PersonalOriginal | null> {
    const ownerId = account(principal);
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

  async learningSourceRevision(
    principal: TrustedPrincipal,
    versionId: string,
  ): Promise<string | null> {
    const owner = account(principal);
    return this.repository.lifecycleRevision
      ? this.repository.lifecycleRevision(owner, versionId)
      : null;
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
    const storedBytes = await this.storage.get(
      original.original.privateStorageKey,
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
    return privateResponse(bytes, original.mediaType);
  }

  private verifiedPage(stored: StoredVersion, page: number) {
    if (!Number.isInteger(page) || page < 1 || page > stored.version.pageCount)
      throw new IntakeError("INVALID_INPUT");
    const entry = stored.manifest.pages[page - 1];
    if (entry.state !== "verified")
      throw new IntakeError("UNAVAILABLE", 503, entry.state === "pending");
    return entry;
  }

  private async readClean(
    stored: StoredVersion,
    page: number,
  ): Promise<Response> {
    const entry = this.verifiedPage(stored, page);
    const expectedHash = cleanReferenceSha256(
      entry.cleanRef,
      stored.version.materialVersionId,
      stored.manifest.revision,
      page,
    );
    if (!sha256.safeParse(expectedHash).success)
      throw new IntakeError("UNAVAILABLE", 503);
    const storedBytes = await this.storage.get(entry.cleanRef);
    if (
      !(storedBytes instanceof Uint8Array) ||
      storedBytes.length === 0 ||
      storedBytes.length > 20 * 1024 * 1024
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const bytes = Uint8Array.from(storedBytes);
    if ((await bytesHash(bytes)) !== expectedHash)
      throw new IntakeError("UNAVAILABLE", 503);
    return privateResponse(bytes, "application/pdf");
  }

  async cleanPage(
    principal: TrustedPrincipal,
    materialVersionId: string,
    page: number,
  ): Promise<Response> {
    const ownerId = account(principal);
    const stored = await this.version(materialVersionId);
    const eligibility = await this.eligibilityFor(ownerId, stored);
    if (!eligibility.eligible) throw new IntakeError("UPLOAD_REQUIRED", 403);
    return this.readClean(stored, page);
  }

  private async verifiedQuestions(stored: StoredVersion) {
    try {
      const candidates =
        (await this.repository.initialCandidates?.(
          stored.version.materialVersionId,
        )) ?? [];
      return await selectVerifiedInitialQuestions(
        [...candidates, ...(stored.initial ? [stored.initial] : [])],
        stored.version,
        stored.manifest,
        this.options.questionEvidence ?? denyQuestionEvidence,
      );
    } catch {
      // Optional question metadata cannot revoke a verified private upload.
      // An unavailable proof/source store never makes a question set shareable.
      return null;
    }
  }

  async initialQuestions(
    principal: TrustedPrincipal,
    materialVersionId: string,
  ): Promise<InitialQuestionSet | null> {
    const ownerId = account(principal);
    const stored = await this.version(materialVersionId);
    if (!(await this.eligibilityFor(ownerId, stored)).eligible)
      throw new IntakeError("UPLOAD_REQUIRED", 403);
    return this.verifiedQuestions(stored);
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
    if (kind !== "material_clean_page" || page === null) return null;
    let stored: StoredVersion;
    try {
      stored = await this.version(id);
    } catch (error) {
      if (error instanceof IntakeError && error.code === "NOT_FOUND")
        return null;
      throw error;
    }
    this.verifiedPage(stored, page);
    const ownerId = await this.options.auditOwner?.(id);
    if (!uuid.safeParse(ownerId).success) return null;
    return {
      kind,
      resourceId: id,
      ownerId: ownerId as string,
      revision: stored.manifest.revision,
      page,
    };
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
    const stored = await this.version(current.resourceId);
    if (stored.manifest.revision !== current.revision)
      throw new IntakeError("REVISION_CONFLICT", 409);
    return this.readClean(stored, current.page as number);
  }
}
