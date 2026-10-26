import { z } from "zod";
import {
  sha256,
  uuid,
  type CleanManifest,
  type MaterialVersion,
} from "../stage2-contracts";
import { IntakeError } from "../intake/errors";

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

// Legacy immutable payload validation only; no cleaned artifacts are generated.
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
