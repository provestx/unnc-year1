// Explicit trusted operator composition only. No HTTP route, publish hook,
// default approval, credential or transport is installed by importing this file.
import {
  parseProductionDeployment,
  type createProductionReviewReaders,
} from "./production-bootstrap";
import {
  loadProductionAssemblyAuthority,
  productionAssemblyReview,
  productionAssemblyDigest,
  type ProductionAssemblyReview,
} from "./production-authority";
import {
  createReviewedProductionAdmissionController,
  verifyReviewedProductionAdmissionState,
} from "./production-admission";
import { productionSchemaHash } from "./production-assembly";
import {
  maintenanceSnapshot,
  releaseCanonicalJson,
  releaseDigest,
  withProductionReleaseMaintenance,
} from "./access/release-maintenance";
import {
  D1BudgetStateStore,
  FiniteBudgetGuard,
  parsePlatformBudgetState,
  platformBudgetGuardBinding,
  type FiniteBudgetPolicy,
} from "./intake/budget";
import { requestHash } from "../lib/intake/primitives";
import {
  releaseReceiptSchema,
  type ReleaseSqlCheck,
} from "../lib/access/release-maintenance";

const closed = () =>
  new Error("Reviewed production open unavailable; admission remains closed");

// G2 and the executor share this exact atomic budget predicate. Reading a
// matching budget is required before open; the approved SQL rechecks its pool
// and monetary policy inside the same transaction as the epoch transition.
export async function productionOpenBudgetCheck(
  policy: FiniteBudgetPolicy,
): Promise<ReleaseSqlCheck> {
  const monetaryPolicy = { ...policy };
  delete (monetaryPolicy as Partial<FiniteBudgetPolicy>).intakeIds;
  delete (monetaryPolicy as Partial<FiniteBudgetPolicy>).resourceScopes;
  return {
    sql: "SELECT CASE WHEN COUNT(*)=1 AND MIN(CASE WHEN json_valid(payload) THEN json_extract(payload,'$.schemaVersion')='platform-ai-budget-v2' AND json_extract(payload,'$.policyHash')=? AND json_type(payload,'$.revision')='integer' AND json_extract(payload,'$.revision')>=0 AND json_type(payload,'$.reservations')='array' ELSE 0 END)=1 THEN 1 ELSE 0 END FROM workbench_snapshot WHERE id=?",
    bindings: [
      await requestHash(monetaryPolicy),
      "stage2-budget:" + policy.approvalId,
    ],
  };
}

export async function executeReviewedProductionOpen({
  database,
  roots,
  sourceRevision,
  resourceIds,
  verifyDeployment,
  assertLease,
  now = Date.now,
}: {
  database: D1Database;
  roots: ReturnType<typeof createProductionReviewReaders>;
  sourceRevision: string;
  resourceIds: ProductionAssemblyReview["resourceIds"];
  // Supplied by trusted operator wiring, never request JSON or a boolean flag.
  // The concrete CLI checks the active exact Worker version, its bindings and
  // independent public version metadata before returning.
  verifyDeployment: (
    review: Readonly<ProductionAssemblyReview>,
  ) => Promise<void>;
  assertLease: () => Promise<void>;
  now?: () => number;
}) {
  if (
    typeof verifyDeployment !== "function" ||
    typeof assertLease !== "function"
  )
    throw closed();
  const deployment = parseProductionDeployment(
    await roots.deployment(sourceRevision),
  );
  if (deployment.sourceRevision !== sourceRevision || !deployment.open)
    throw closed();
  const authority = await loadProductionAssemblyAuthority({
    database,
    approvalId: deployment.assemblyApprovalId,
    sourceRevision,
    resourceIds,
    root: roots.assembly,
    now,
  });
  const review = productionAssemblyReview(authority, database);
  if (!!deployment.model !== (review.modelDispatch !== "disabled"))
    throw closed();
  const operation = deployment.open.input;
  if (
    operation.expectedRevision !== review.initialClosedRevision ||
    operation.revision === operation.expectedRevision ||
    operation.manifestHash !== review.manifestHash ||
    (await productionSchemaHash(database)) !== review.schemaHash
  )
    throw closed();
  // Reject absent, stale or mismatched action/operation records before the
  // operator can acquire a lease or submit a transition. The existing action
  // controller still applies its full schema and repeats every authority check.
  const approved = (await roots.admission.read(deployment.open.approvalId)) as {
    schemaVersion?: string;
    approvalId?: string;
    resourceId?: string;
    sourceRevision?: string;
    assemblyDigest?: string;
    action?: string;
    inputDigest?: string;
    expiresAt?: number;
  } | null;
  const alias = await roots.admission.readOperation(operation.operationId);
  if (
    !approved ||
    releaseCanonicalJson(approved) !== releaseCanonicalJson(alias) ||
    approved.schemaVersion !== "unnc-production-admission-action-v1" ||
    approved.approvalId !== deployment.open.approvalId ||
    approved.action !== "open" ||
    approved.resourceId !== review.resourceIds.database ||
    approved.sourceRevision !== sourceRevision ||
    approved.assemblyDigest !== productionAssemblyDigest(authority, database) ||
    approved.inputDigest !==
      (await releaseDigest(
        releaseCanonicalJson({ action: "open", input: operation }),
      )) ||
    !Number.isSafeInteger(approved.expiresAt) ||
    approved.expiresAt! <= now()
  )
    throw closed();
  await verifyDeployment(review);
  if (deployment.model) {
    const store = new D1BudgetStateStore(database);
    const guard = new FiniteBudgetGuard({
      policy: deployment.model.policy as FiniteBudgetPolicy,
      store,
    });
    const binding = await platformBudgetGuardBinding(guard, database);
    const raw = await store.read(binding.approvalId);
    if (!raw) throw closed();
    const state = await parsePlatformBudgetState(raw);
    if (state.policyHash !== binding.policyHash) throw closed();
    const required = await productionOpenBudgetCheck(
      deployment.model.policy as FiniteBudgetPolicy,
    );
    const approval = (await roots.admission.read(
      deployment.open.approvalId,
    )) as { checks?: ReleaseSqlCheck[] } | null;
    if (
      !approval?.checks?.some(
        (check) =>
          releaseCanonicalJson(check) === releaseCanonicalJson(required),
      )
    )
      throw closed();
  }
  return withProductionReleaseMaintenance(database, authority, async () => {
    const before = await maintenanceSnapshot(database);
    if (
      before.state !== "closed" ||
      before.revision !== operation.expectedRevision ||
      before.manifestHash !== review.manifestHash ||
      before.deploymentRevision !== review.deploymentRevision
    )
      throw closed();
    await verifyReviewedProductionAdmissionState(
      database,
      authority,
      roots.admission,
    );
    await verifyDeployment(review);
    await assertLease();
    const admission = createReviewedProductionAdmissionController({
      database,
      authority,
      root: roots.admission,
      now,
    });
    const receipt = releaseReceiptSchema.parse(
      await admission.open(deployment.open!.approvalId, operation),
    );
    const after = await maintenanceSnapshot(database);
    if (
      receipt.action !== "open" ||
      receipt.state !== "open" ||
      after.state !== "open" ||
      after.revision !== operation.revision ||
      after.manifestHash !== review.manifestHash ||
      after.deploymentRevision !== review.deploymentRevision
    )
      throw closed();
    await verifyReviewedProductionAdmissionState(
      database,
      authority,
      roots.admission,
    );
    return receipt;
  });
}
