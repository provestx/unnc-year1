import { z } from "zod";
import {
  uuid,
  type Eligibility,
  type TrustedPrincipal,
} from "../stage2-contracts";
import { IntakeError } from "../intake/errors";
import { account, validId } from "../intake/primitives";

// Server-owned snapshots only: reuse MaterialService's receipt verification,
// including account, version, original, commitment and revocation checks. Its
// single eligibility lookup cannot certify a complete multi-receipt snapshot.
// Neither references nor referencesComplete may come from request/model data.
// This module grants no access.
export type QualifiedContributionReference = {
  accountId: string;
  eligibility: Eligibility | null;
};
export type ContributionWithdrawalInput = {
  ownerId: string;
  materialVersionId: string;
  references: readonly QualifiedContributionReference[];
  // True only after the server enumerates all contributions for this version,
  // including every active receipt belonging to the withdrawing account.
  referencesComplete: boolean;
  withdrawnAt: string;
};
export type ContributionWithdrawalPlan = {
  ownerId: string;
  materialVersionId: string;
  revokeReceiptIds: readonly string[];
  eligibilityAfter: "revoked" | "undetermined";
  sharedMaterial: "retain" | "trash_restore_only";
  reason:
    | "other_valid_contributor"
    | "references_unverified"
    | "no_other_valid_contributor";
  retentionUntil: string | null;
  permanentCleanupRequiresConfirmation: true;
};

const instant = z.string().datetime({ offset: true });
const retentionMilliseconds = 30 * 24 * 60 * 60 * 1000;
const eligibilitySnapshot = z
  .object({
    materialVersionId: uuid,
    receiptId: uuid.nullable(),
    eligible: z.boolean(),
    reason: z.enum([
      "verified_upload",
      "upload_required",
      "version_mismatch",
      "reclaimed",
    ]),
    cleanState: z.enum(["pending", "partial", "ready", "failed"]),
    availablePages: z.array(z.number().int().min(1).max(2000)).max(2000),
    initialQuestions: z.enum(["ready", "pending", "unavailable"]),
  })
  .refine((value) =>
    value.eligible
      ? value.reason === "verified_upload" && value.receiptId !== null
      : value.reason !== "verified_upload" && value.receiptId === null,
  );
const referenceSnapshot = z.object({
  accountId: uuid,
  eligibility: eligibilitySnapshot,
});

function retentionUntil(withdrawnAt: string): string {
  if (!instant.safeParse(withdrawnAt).success)
    throw new IntakeError("INVALID_INPUT");
  const deadline = Date.parse(withdrawnAt) + retentionMilliseconds;
  if (!Number.isFinite(deadline) || deadline > 8640000000000000)
    throw new IntakeError("INVALID_INPUT");
  return new Date(deadline).toISOString();
}

function ownedVersion(
  principal: TrustedPrincipal,
  input: { ownerId: string; materialVersionId: string },
): void {
  const ownerId = account(principal, "own:uploads:write");
  if (input.ownerId !== ownerId) throw new IntakeError("FORBIDDEN", 403);
  validId(input.materialVersionId);
}

// A pure plan, not a durable revocation or a storage action. Callers must revoke
// all returned receipts atomically, invalidate account-scoped reads, and recheck
// qualification through MaterialService before claiming withdrawal succeeded.
export function planContributionWithdrawal(
  principal: TrustedPrincipal,
  input: ContributionWithdrawalInput,
): ContributionWithdrawalPlan {
  ownedVersion(principal, input);
  const deadline = retentionUntil(input.withdrawnAt);
  if (
    !Array.isArray(input.references) ||
    typeof input.referencesComplete !== "boolean"
  )
    throw new IntakeError("INVALID_INPUT");

  const revokeReceiptIds = new Set<string>();
  const receipts = new Map<string, string>();
  const ambiguousReceipts = new Set<string>();
  let unverified = !input.referencesComplete;
  let ownerUnverified = !input.referencesComplete;
  let otherContributor = false;
  for (const raw of input.references) {
    const parsed = referenceSnapshot.safeParse(raw);
    if (!parsed.success) {
      unverified = true;
      // An unknown account cannot prove that all owner's uploads were listed.
      if (
        !raw ||
        raw.accountId === input.ownerId ||
        !uuid.safeParse(raw.accountId).success
      )
        ownerUnverified = true;
      continue;
    }
    const { accountId, eligibility } = parsed.data;
    if (eligibility.materialVersionId !== input.materialVersionId) {
      unverified = true;
      if (accountId === input.ownerId) ownerUnverified = true;
      continue;
    }
    if (!eligibility.eligible) continue;
    const receiptId = eligibility.receiptId as string;
    if (ambiguousReceipts.has(receiptId)) continue;
    const previousOwner = receipts.get(receiptId);
    if (previousOwner && previousOwner !== accountId) {
      unverified = ownerUnverified = true;
      ambiguousReceipts.add(receiptId);
      revokeReceiptIds.delete(receiptId);
      continue;
    }
    receipts.set(receiptId, accountId);
    if (accountId === input.ownerId) revokeReceiptIds.add(receiptId);
    else otherContributor = true;
  }
  // Empty/already-revoked snapshots prove no withdrawal authority. Idempotent
  // replay needs a persisted, server-owned withdrawal proof outside this plan.
  if (revokeReceiptIds.size === 0) unverified = ownerUnverified = true;
  const sharedMaterial =
    unverified || otherContributor ? "retain" : "trash_restore_only";
  return {
    ownerId: input.ownerId,
    materialVersionId: input.materialVersionId,
    revokeReceiptIds: [...revokeReceiptIds].sort(),
    eligibilityAfter: ownerUnverified ? "undetermined" : "revoked",
    sharedMaterial,
    reason: unverified
      ? "references_unverified"
      : otherContributor
        ? "other_valid_contributor"
        : "no_other_valid_contributor",
    retentionUntil: sharedMaterial === "trash_restore_only" ? deadline : null,
    permanentCleanupRequiresConfirmation: true,
  };
}

// Callers supply a server-owned tombstone/clock and must verify the material is
// in trash_restore_only state; this time calculation is not restore authority.
// Restoring retained material never reactivates a receipt or upload entitlement.
// The deadline is exclusive; expiry still does not authorize permanent cleanup.
export function planMaterialRestoration(
  principal: TrustedPrincipal,
  input: {
    ownerId: string;
    materialVersionId: string;
    withdrawnAt: string;
    now: string;
  },
): {
  restoreAllowed: boolean;
  retentionUntil: string;
  eligibilityRestored: false;
  permanentCleanupRequiresConfirmation: true;
} {
  ownedVersion(principal, input);
  const deadline = retentionUntil(input.withdrawnAt);
  if (!instant.safeParse(input.now).success)
    throw new IntakeError("INVALID_INPUT");
  const now = Date.parse(input.now);
  return {
    restoreAllowed:
      now >= Date.parse(input.withdrawnAt) && now < Date.parse(deadline),
    retentionUntil: deadline,
    eligibilityRestored: false,
    permanentCleanupRequiresConfirmation: true,
  };
}
