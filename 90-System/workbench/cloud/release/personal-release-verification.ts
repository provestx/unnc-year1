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
}: {
  database: D1Database;
  authority: ProductionAssemblyAuthority;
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
  return Object.freeze({
    database,
    async assembly(scope: PersonalReleaseVerificationScope) {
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
      const saved = productionBackupAggregateProofSummary(proof);
      const summary = complete ? saved : await aggregate.verify(proof);
      const artifact = summary.core.protectedArtifact;
      return (
        summary.aggregateSha256 === saved.aggregateSha256 &&
        summary.application.complete === true &&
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
    },
  });
}
