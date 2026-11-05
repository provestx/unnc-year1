// Read-only checks for a later explicit activation; these do not verify the
// browser, change a flag, install the fence, or authorize a release.
import { migrateLargeUploads } from "./large-upload-0024.mjs";
import { confirmScanCutover } from "./confirm-scan-cutover.mjs";

export async function checkRangeActivationReadiness({
  db,
  leaseOwner,
  sourceRevision,
  assertLease,
  requireParallel = false,
  cutoverReceipt,
  candidateVersionId,
  inspectMigration = migrateLargeUploads,
  confirmFence = confirmScanCutover,
} = {}) {
  if (
    !db ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
    typeof assertLease !== "function" ||
    typeof inspectMigration !== "function" ||
    typeof requireParallel !== "boolean" ||
    typeof confirmFence !== "function"
  )
    throw new Error("Range activation readiness unavailable");
  await assertLease(leaseOwner);
  const migration = await inspectMigration(db, {
    leaseOwner,
    sourceRevision,
    readOnly: true,
  });
  if (
    migration?.state !== "already-applied-readback-confirmed" ||
    migration.migration !== "0024"
  )
    throw new Error("Range migration 0024 is unconfirmed");
  if (requireParallel) {
    if (
      !cutoverReceipt ||
      cutoverReceipt.leaseOwner !== leaseOwner ||
      cutoverReceipt.sourceSha !== sourceRevision ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
        candidateVersionId ?? "",
      ) ||
      cutoverReceipt.candidateId !== candidateVersionId ||
      !(await confirmFence(cutoverReceipt))
    )
      throw new Error("Parallel scan cutover is unconfirmed");
  }
  await assertLease(leaseOwner);
  return Object.freeze({
    migration0024Verified: true,
    parallelFenceVerified: requireParallel ? true : null,
    remoteBrowserVerified: false,
    activationAuthorized: false,
  });
}
