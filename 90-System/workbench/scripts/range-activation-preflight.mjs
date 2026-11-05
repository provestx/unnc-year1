// Read-only range preflight. A caller must supply an independently verified
// remote acceptance reader; a source comparison alone is not a test receipt.
import { isDeepStrictEqual } from "node:util";
import { assertClosedRangeCandidate } from "./serialize-range-activation.mjs";
import { checkRangeActivationReadiness } from "./range-activation-readiness.mjs";

export async function assertRangeAcceptance(verifyAcceptance, sha, activeId) {
  if (typeof verifyAcceptance !== "function")
    throw new Error("Range activation evidence unavailable");
  const evidence = await verifyAcceptance({
    sourceSha: sha,
    activeVersionId: activeId,
  });
  if (
    evidence?.sourceSha !== sha ||
    evidence?.activeVersionId !== activeId ||
    evidence.pdf !== true ||
    evidence.office !== true ||
    evidence.image !== true ||
    evidence.remote !== true
  )
    throw new Error("Remote range acceptance unconfirmed");
}

export async function checkRangeActivation({
  sha,
  owner,
  db,
  assertLease,
  verifySource,
  readActive,
  readCheckpoint,
  inspectMigration,
  verifyAcceptance,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
    !db ||
    [
      assertLease,
      verifySource,
      readActive,
      readCheckpoint,
      inspectMigration,
      verifyAcceptance,
    ].some((item) => typeof item !== "function")
  )
    throw new Error("Range activation evidence unavailable");
  await assertLease(owner);
  await verifySource(sha);
  const active = await readActive(),
    checkpoint = await readCheckpoint();
  assertClosedRangeCandidate(active, sha);
  if (
    checkpoint?.phase !== "range-ready" ||
    checkpoint.sourceSha !== sha ||
    checkpoint.candidateVersionId !== active.id
  )
    throw new Error("Closed range checkpoint unconfirmed");
  await checkRangeActivationReadiness({
    db,
    leaseOwner: owner,
    sourceRevision: sha,
    assertLease,
    inspectMigration,
  });
  await assertRangeAcceptance(verifyAcceptance, sha, active.id);
  await assertLease(owner);
  await verifySource(sha);
  const after = await readActive(),
    afterCheckpoint = await readCheckpoint();
  if (
    after?.id !== active.id ||
    !isDeepStrictEqual(after.version?.resources, active.version.resources) ||
    !isDeepStrictEqual(afterCheckpoint, checkpoint)
  )
    throw new Error("Range activation baseline changed");
  return Object.freeze({
    sourceSha: sha,
    activeVersionId: active.id,
    readyForCandidatePreparation: true,
  });
}
