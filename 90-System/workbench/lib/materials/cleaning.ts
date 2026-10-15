import { z } from "zod";
import {
  sha256,
  uuid,
  type CleanManifest,
  type MaterialVersion,
} from "../stage2-contracts";
import { IntakeError } from "../intake/errors";
import { bytesHash } from "../intake/primitives";

const revision = z.string().min(1).max(120);
const pageNumber = z.number().int().min(1).max(2000);
const unavailablePage = z
  .object({
    page: pageNumber,
    state: z.enum(["pending", "blocked", "failed"]),
    cleanRef: z.null(),
    reason: z.string().min(1).max(200),
  })
  .strict();
const verifiedPage = z
  .object({
    page: pageNumber,
    state: z.literal("verified"),
    cleanRef: z.string().min(1).max(500),
    reason: z.null(),
  })
  .strict();
const manifestSchema = z
  .object({
    materialVersionId: uuid,
    revision,
    sanitizerVersion: z.string().min(1).max(120),
    state: z.enum(["pending", "partial", "ready", "failed"]),
    pages: z
      .array(z.union([unavailablePage, verifiedPage]))
      .min(1)
      .max(2000),
  })
  .strict();

export function cleanReferenceSha256(
  cleanRef: string,
  versionId: string,
  manifestRevision: string,
  page: number,
): string | null {
  try {
    const prefix = `clean/${versionId}/${encodeURIComponent(manifestRevision)}/${page}/`;
    const digest = cleanRef.startsWith(prefix)
      ? cleanRef.slice(prefix.length)
      : null;
    return sha256.safeParse(digest).success ? digest : null;
  } catch {
    return null;
  }
}

// v1 stores the version and its manifest under one revision. A separately
// mutable manifest requires a new, explicit trusted revision relationship.
export function validateCleanManifest(
  input: unknown,
  version: Pick<
    MaterialVersion,
    "materialVersionId" | "revision" | "pageCount"
  >,
): CleanManifest {
  const parsed = manifestSchema.safeParse(input);
  if (!parsed.success) throw new IntakeError("UNAVAILABLE", 503);
  const manifest = parsed.data;
  if (
    manifest.materialVersionId !== version.materialVersionId ||
    manifest.revision !== version.revision ||
    manifest.pages.length !== version.pageCount ||
    manifest.pages.some((page, index) => page.page !== index + 1)
  ) {
    throw new IntakeError("UNAVAILABLE", 503);
  }
  const verified = manifest.pages.filter((page) => page.state === "verified");
  const refs = verified.map((page) => page.cleanRef);
  if (
    new Set(refs).size !== refs.length ||
    verified.some(
      (page) =>
        !cleanReferenceSha256(
          page.cleanRef,
          manifest.materialVersionId,
          manifest.revision,
          page.page,
        ),
    ) ||
    (manifest.state === "ready" && verified.length !== manifest.pages.length) ||
    (manifest.state === "partial" &&
      (verified.length === 0 || verified.length === manifest.pages.length)) ||
    ((manifest.state === "pending" || manifest.state === "failed") &&
      verified.length !== 0)
  ) {
    throw new IntakeError("UNAVAILABLE", 503);
  }
  return manifest;
}

export type OriginalPageSample = {
  page: number;
  sourceDocumentSha256: string;
  bytes: Uint8Array;
  annotationCount: number;
  flattenedNotesPossible: boolean;
};
export type TrustedBasePage = {
  materialVersionId: string;
  revision: string;
  page: number;
  provenance: "independent_source";
  bytes: Uint8Array;
};
export type CleaningProof = {
  materialVersionId: string;
  revision: string;
  page: number;
  sourceDocumentSha256: string;
  originalPageSha256: string;
  cleanPageSha256: string;
  bodyPreserved: true;
  privateNotesRemoved: true;
};

// These adapters are trust anchors supplied by the server. An upload, model
// reply, annotation count or a client-provided proof cannot implement them.
export interface TrustedCleaningAdapter {
  resolveBase(input: {
    materialVersionId: string;
    revision: string;
    page: number;
    serverSha256: string;
  }): Promise<TrustedBasePage | null>;
  verify(input: {
    original: OriginalPageSample;
    base: TrustedBasePage;
  }): Promise<CleaningProof | null>;
}
export type VerifiedPageArtifact = {
  page: number;
  cleanRef: string;
  bytes: Uint8Array;
  sha256: string;
};
export type CleaningResult = {
  manifest: CleanManifest;
  artifacts: readonly VerifiedPageArtifact[];
};
const proofSchema = z
  .object({
    materialVersionId: uuid,
    revision,
    page: pageNumber,
    sourceDocumentSha256: sha256,
    originalPageSha256: sha256,
    cleanPageSha256: sha256,
    bodyPreserved: z.literal(true),
    privateNotesRemoved: z.literal(true),
  })
  .strict();

// No model or storage writes: callers persist verified artifacts privately
// before publishing the manifest. Missing independent evidence blocks a page.
export async function cleanIsolatedPages(
  version: MaterialVersion,
  originals: readonly OriginalPageSample[],
  adapter: TrustedCleaningAdapter,
): Promise<CleaningResult> {
  if (
    !uuid.safeParse(version.materialVersionId).success ||
    !sha256.safeParse(version.serverSha256).success ||
    !revision.safeParse(version.revision).success ||
    !Number.isInteger(version.pageCount) ||
    version.pageCount < 1 ||
    version.pageCount > 2000 ||
    originals.length !== version.pageCount ||
    originals.reduce((total, page) => total + (page.bytes?.length ?? 0), 0) >
      40 * 1024 * 1024 ||
    originals.some(
      (page, index) =>
        page.page !== index + 1 ||
        page.sourceDocumentSha256 !== version.serverSha256 ||
        !(page.bytes instanceof Uint8Array) ||
        page.bytes.length === 0 ||
        page.bytes.length > 20 * 1024 * 1024 ||
        !Number.isInteger(page.annotationCount) ||
        page.annotationCount < 0 ||
        typeof page.flattenedNotesPossible !== "boolean",
    )
  ) {
    throw new IntakeError("INVALID_INPUT");
  }
  const pages: CleanManifest["pages"][number][] = [];
  const artifacts: VerifiedPageArtifact[] = [];
  for (const original of originals) {
    try {
      const base = await adapter.resolveBase({
        materialVersionId: version.materialVersionId,
        revision: version.revision,
        page: original.page,
        serverSha256: version.serverSha256,
      });
      if (!base) {
        pages.push({
          page: original.page,
          state: "blocked",
          cleanRef: null,
          reason: "NO_TRUSTED_INDEPENDENT_BASE",
        });
        continue;
      }
      if (
        base.materialVersionId !== version.materialVersionId ||
        base.revision !== version.revision ||
        base.page !== original.page ||
        base.provenance !== "independent_source" ||
        !(base.bytes instanceof Uint8Array) ||
        base.bytes.length === 0 ||
        base.bytes.length > 20 * 1024 * 1024
      ) {
        throw new Error("INVALID_BASE");
      }
      const sourceBytes = Uint8Array.from(original.bytes);
      const cleanBytes = Uint8Array.from(base.bytes);
      const [originalHash, cleanHash] = await Promise.all([
        bytesHash(sourceBytes),
        bytesHash(cleanBytes),
      ]);
      const proof = proofSchema.safeParse(
        await adapter.verify({
          original: { ...original, bytes: Uint8Array.from(sourceBytes) },
          base: { ...base, bytes: Uint8Array.from(cleanBytes) },
        }),
      );
      if (
        !proof.success ||
        proof.data.materialVersionId !== version.materialVersionId ||
        proof.data.revision !== version.revision ||
        proof.data.page !== original.page ||
        proof.data.sourceDocumentSha256 !== version.serverSha256 ||
        proof.data.originalPageSha256 !== originalHash ||
        proof.data.cleanPageSha256 !== cleanHash
      ) {
        pages.push({
          page: original.page,
          state: "blocked",
          cleanRef: null,
          reason: "CLEANING_NOT_VERIFIED",
        });
        continue;
      }
      const cleanRef = `clean/${version.materialVersionId}/${encodeURIComponent(version.revision)}/${original.page}/${cleanHash}`;
      pages.push({
        page: original.page,
        state: "verified",
        cleanRef,
        reason: null,
      });
      artifacts.push({
        page: original.page,
        cleanRef,
        bytes: cleanBytes,
        sha256: cleanHash,
      });
    } catch {
      pages.push({
        page: original.page,
        state: "failed",
        cleanRef: null,
        reason: "CLEANING_UNAVAILABLE",
      });
    }
  }
  const manifest: CleanManifest = {
    materialVersionId: version.materialVersionId,
    revision: version.revision,
    sanitizerVersion: "independent-base-proof-v1",
    state:
      artifacts.length === pages.length
        ? "ready"
        : artifacts.length
          ? "partial"
          : "failed",
    pages,
  };
  return { manifest: validateCleanManifest(manifest, version), artifacts };
}
