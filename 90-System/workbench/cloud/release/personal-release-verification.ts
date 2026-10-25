import {
  maintenanceSnapshot,
  releaseCanonicalJson,
} from "../access/release-maintenance";
import {
  assertReviewedProductionAdmissionState,
  type ReviewedProductionAdmissionState,
} from "../production-admission";
// Server composition only: JSON summaries cannot substitute for branded proofs.
import {
  productionAssemblyReview,
  type ProductionAssemblyAuthority,
} from "../production-authority";
import {
  productionBackupAggregateProofSummary,
  type ProductionBackupAggregateProof,
  type ProductionBackupAggregateSummary,
} from "../production-backup-aggregate";
export type PersonalReleaseVerificationScope = {
  sourceRevision: string;
  resourceId: string;
  assemblyApprovalId: string;
  closeOperationId: string;
  closedEpoch: {
    revision: string;
    manifestHash: string;
    deploymentRevision: string;
  };
  protection: {
    artifactRef: string;
    artifactSha256: string;
    restoreEvidenceSha256: string;
    sourceResourceId: string;
    targetResourceId: string;
    sourceSnapshotSha256: string;
  };
};
export function createPersonalReleaseVerification({
  database,
  authority,
  aggregate,
  proof,
  admissionState,
}: {
  database: D1Database;
  authority: ProductionAssemblyAuthority;
  admissionState: ReviewedProductionAdmissionState;
  aggregate: {
    verify(
      proof: ProductionBackupAggregateProof,
    ): Promise<ProductionBackupAggregateSummary>;
  };
  proof: ProductionBackupAggregateProof;
}) {
  // Validate brands immediately, before returning a port to an operator.
  productionAssemblyReview(authority, database);
  productionBackupAggregateProofSummary(proof);
  const confirmations = new Map<
    string,
    Promise<ProductionBackupAggregateSummary>
  >();
  return Object.freeze({
    database,
    async assembly(scope: PersonalReleaseVerificationScope) {
      assertReviewedProductionAdmissionState(
        admissionState,
        database,
        authority,
        {
          state: "closed",
          revision: scope.closedEpoch.revision,
          manifestHash: scope.closedEpoch.manifestHash,
          deploymentRevision: scope.closedEpoch.deploymentRevision,
        },
      );
      const closedOperation = await database
        .prepare(
          "SELECT o.action FROM release_maintenance m JOIN release_maintenance_operations o ON o.operation_id=m.operation_id WHERE m.singleton=1 AND m.operation_id=?",
        )
        .bind(scope.closeOperationId)
        .first<{ action: string }>();
      if (closedOperation?.action !== "close") return false;
      const review = productionAssemblyReview(authority, database);
      return (
        review.approvalId === scope.assemblyApprovalId &&
        review.sourceRevision === scope.sourceRevision &&
        review.resourceIds.database === scope.resourceId &&
        review.manifestHash === scope.closedEpoch.manifestHash &&
        review.initialClosedRevision === scope.closedEpoch.revision &&
        review.deploymentRevision === scope.closedEpoch.deploymentRevision
      );
    },
    async protection(
      scope: PersonalReleaseVerificationScope,
      { complete = false }: { complete?: boolean } = {},
    ) {
      // After a confirmed schema commit, the current source intentionally differs.
      // Retain the opaque proof minted before migration; never recapture over it.
      // A cold operator must separately reconstruct that verified protected proof.
      scope = structuredClone(scope);
      const expected = {
        state: "closed" as const,
        revision: scope.closedEpoch.revision,
        manifestHash: scope.closedEpoch.manifestHash,
        deploymentRevision: scope.closedEpoch.deploymentRevision,
      };
      const checkEpoch = async () => {
        productionAssemblyReview(authority, database);
        assertReviewedProductionAdmissionState(
          admissionState,
          database,
          authority,
          expected,
        );
        if (
          releaseCanonicalJson(await maintenanceSnapshot(database)) !==
          releaseCanonicalJson(expected)
        )
          throw Error("Protection epoch changed; release closed");
      };
      await checkEpoch();
      const saved = productionBackupAggregateProofSummary(proof);
      const matches = (summary: ProductionBackupAggregateSummary) => {
        const artifact = summary.core.protectedArtifact;
        return (
          summary.aggregateSha256 === saved.aggregateSha256 &&
          summary.application.complete === true &&
          summary.application.schemaProfile === "daily-0012-v1" &&
          summary.core.protectedArtifactPersisted === true &&
          summary.core.actualIndependentReadback === true &&
          summary.sourceRevision === scope.sourceRevision &&
          summary.core.closedRevision === scope.closedEpoch.revision &&
          summary.core.manifestHash === scope.closedEpoch.manifestHash &&
          summary.core.deploymentRevision ===
            scope.closedEpoch.deploymentRevision &&
          summary.core.sourceResourceIds.includes(scope.resourceId) &&
          summary.core.targetResourceIds.includes(
            scope.protection.targetResourceId,
          ) &&
          scope.protection.sourceResourceId === scope.resourceId &&
          scope.protection.targetResourceId !== scope.resourceId &&
          artifact?.ref === scope.protection.artifactRef &&
          artifact.ciphertextSha256 === scope.protection.artifactSha256 &&
          summary.aggregateSha256 === scope.protection.restoreEvidenceSha256 &&
          summary.snapshotSha256 === scope.protection.sourceSnapshotSha256
        );
      };
      if (!matches(saved)) return false;
      // This proof already covers the complete independent artifact restore.
      // While the exact closed epoch is held, registered writers cannot start;
      // the runner separately fences every old typed row at transaction bounds.
      // Reuse only a successful verification of this opaque proof and full root
      // scope. A new root/epoch/proof requires its own verification; no persistence.
      const key = releaseCanonicalJson(scope);
      let summary = saved;
      if (!complete) {
        let pending = confirmations.get(key);
        if (!pending) {
          pending = aggregate.verify(proof);
          confirmations.set(key, pending);
          if (confirmations.size > 16)
            confirmations.delete(confirmations.keys().next().value!);
        }
        try {
          summary = await pending;
        } catch (error) {
          if (confirmations.get(key) === pending) confirmations.delete(key);
          throw error;
        }
      }
      await checkEpoch();
      const accepted = matches(summary);
      if (!accepted) confirmations.delete(key);
      return accepted;
    },
  });
}
