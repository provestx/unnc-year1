// Only server composition supplies these independent read ports. Request JSON,
// environment strings, resource names and a self-reported digest grant nothing.
import { z } from "zod";
import { sha256, uuid } from "../lib/stage2-contracts";
import {
  releaseSymbol,
  releaseSourceRef,
} from "../lib/access/release-maintenance";

const evidenceNames = [
  "schema",
  "nativeIdentity",
  "privateResources",
  "backgroundRecovery",
  "completeBackupRestore",
  "permissionAudit",
  "sourceValidation",
] as const;
const reviewSchema = z
  .object({
    schemaVersion: z.literal("unnc-production-assembly-approval-v1"),
    approvalId: releaseSourceRef,
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
    deploymentRevision: releaseSymbol,
    resourceIds: z
      .object({
        database: releaseSourceRef,
        originals: releaseSourceRef,
        clean: releaseSourceRef,
        background: releaseSourceRef,
      })
      .strict(),
    backgroundKind: z.enum(["durable_outbox", "queue"]),
    initialClosedRevision: uuid,
    manifestHash: sha256,
    schemaHash: sha256,
    modelDispatch: z.literal("disabled"),
    evidence: z
      .object({
        schema: sha256,
        nativeIdentity: sha256,
        privateResources: sha256,
        backgroundRecovery: sha256,
        completeBackupRestore: sha256,
        permissionAudit: sha256,
        sourceValidation: sha256,
      })
      .strict(),
    expiresAt: z.number().int().safe().positive(),
  })
  .strict();
export type ProductionAssemblyReview = z.infer<typeof reviewSchema>;
export type ProductionReviewRoot = {
  read(approvalId: string): Promise<unknown>;
  // Each record must be independently loaded and bound to the exact review.
  // This is not an HTTP validator of caller-submitted evidence.
  readEvidence(
    kind: (typeof evidenceNames)[number],
    digest: string,
  ): Promise<{
    kind: (typeof evidenceNames)[number];
    digest: string;
    approvalId: string;
    sourceRevision: string;
    manifestHash: string;
  } | null>;
};
declare const authorityBrand: unique symbol;
export type ProductionAssemblyAuthority = { readonly [authorityBrand]: true };
type Saved = {
  database: D1Database;
  review: Readonly<ProductionAssemblyReview>;
  hash: string;
  now: () => number;
};
const authorities = new WeakMap<object, Saved>();
const closed = () =>
  new Error("Reviewed production assembly unavailable; admission closed");
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}
const releaseCanonicalJson = (value: unknown) =>
  JSON.stringify(canonical(value));
const releaseDigest = async (value: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  )
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
const freeze = <T>(value: T): T => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
export async function loadProductionAssemblyAuthority({
  database,
  approvalId,
  sourceRevision,
  resourceIds,
  root,
  now = Date.now,
}: {
  database: D1Database;
  approvalId: string;
  sourceRevision: string;
  resourceIds: ProductionAssemblyReview["resourceIds"];
  root: ProductionReviewRoot;
  now?: () => number;
}): Promise<ProductionAssemblyAuthority> {
  if (
    !database ||
    typeof database.prepare !== "function" ||
    typeof root?.read !== "function" ||
    typeof root?.readEvidence !== "function" ||
    typeof now !== "function"
  )
    throw closed();
  const first = reviewSchema.safeParse(await root.read(approvalId));
  if (!first.success) throw closed();
  const saved = freeze(structuredClone(first.data));
  if (
    saved.approvalId !== approvalId ||
    saved.sourceRevision !== sourceRevision ||
    releaseCanonicalJson(saved.resourceIds) !==
      releaseCanonicalJson(resourceIds) ||
    saved.expiresAt <= now()
  )
    throw closed();
  const hash = await releaseDigest(releaseCanonicalJson(saved));
  for (const kind of evidenceNames) {
    const record = await root.readEvidence(kind, saved.evidence[kind]);
    if (
      !record ||
      record.kind !== kind ||
      record.digest !== saved.evidence[kind] ||
      record.approvalId !== approvalId ||
      record.sourceRevision !== sourceRevision ||
      record.manifestHash !== saved.manifestHash
    )
      throw closed();
  }
  const last = reviewSchema.safeParse(await root.read(approvalId));
  if (
    !last.success ||
    releaseCanonicalJson(last.data) !== releaseCanonicalJson(saved) ||
    saved.expiresAt <= now()
  )
    throw closed();
  const authority = Object.freeze({}) as ProductionAssemblyAuthority;
  authorities.set(authority, { database, review: saved, hash, now });
  return authority;
}
export function productionAssemblyReview(
  authority: ProductionAssemblyAuthority,
  database: D1Database,
): Readonly<ProductionAssemblyReview> {
  const saved =
    authority && typeof authority === "object"
      ? authorities.get(authority)
      : undefined;
  if (
    !saved ||
    saved.database !== database ||
    saved.review.expiresAt <= saved.now()
  )
    throw closed();
  return saved.review;
}
export function productionAssemblyDigest(
  authority: ProductionAssemblyAuthority,
  database: D1Database,
): string {
  productionAssemblyReview(authority, database);
  return authorities.get(authority)!.hash;
}
