import { recoverPriorCandidate } from "./range-candidate-recovery.mjs";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import {
  createLiveWriteRouteAssertion,
  createStagedWriteRouteAssertion,
} from "./range-candidate-request.mjs";
import {
  registerExistingOwnerCandidate,
  unregisterExistingOwnerCandidate,
  registerCandidateOperation,
  completeCandidateOperation,
  readCompletedCandidateOperation,
} from "./range-candidate-registration.mjs";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export async function verifyRemoteReceipt({
  sourceSha,
  candidateVersionId,
  activeVersionId,
  runId,
  leaseOwner,
  assertLease,
  live = false,
  query = d1,
  route = live
    ? createLiveWriteRouteAssertion
    : createStagedWriteRouteAssertion,
  recover = recoverPriorCandidate,
  registerOwner = registerExistingOwnerCandidate,
  unregisterOwner = unregisterExistingOwnerCandidate,
  register = registerCandidateOperation,
  complete = completeCandidateOperation,
  readComplete = readCompletedCandidateOperation,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 15 * 60_000,
  announce = (value) => console.log(JSON.stringify({ rangeAcceptance: value })),
  resumeIntakeId,
} = {}) {
  if (resumeIntakeId !== undefined && !uuid.test(resumeIntakeId))
    throw Error("Published intake identity invalid");
  const verify = route({
    sourceSha,
    candidateVersionId,
    activeVersionId,
    assertLease,
  });
  await verify({ sourceSha, candidateVersionId });
  const owner = await query(
    "SELECT u.id FROM auth_users u JOIN platform_owner o ON o.user_id=u.id AND o.singleton=1 WHERE u.username='provest' AND u.role='user'",
    [],
  );
  if (owner?.results?.length !== 1 || !uuid.test(owner.results[0].id ?? ""))
    throw Error("Existing owner unavailable");
  const accountId = owner.results[0].id;
  const context = {
    sourceSha,
    candidateVersionId,
    activeVersionId,
    runId,
    leaseOwner,
    accountId,
    assertLease,
  };
  const previous = await recover({
    sourceSha,
    candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    assertLease,
    query,
  });
  if (previous) {
    await verify({ sourceSha, candidateVersionId });
    return {
      ...previous,
      sourceSha,
      candidateVersionId,
      activeVersionId,
      runId,
      leaseOwner,
      actualCandidateVerified: true,
    };
  }
  const registration = await registerOwner(context);
  const operationId = await register(context);
  if (!uuid.test(operationId ?? ""))
    throw Error("Acceptance operation unavailable");
  announce({
    sourceSha,
    candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    operationId,
    ...(resumeIntakeId ? { resumeIntakeId } : {}),
  });
  const deadline = Date.now() + timeoutMs;
  let receipt;
  while (Date.now() < deadline) {
    await assertLease();
    const rows = await query("SELECT payload FROM task_sync_state WHERE id=?", [
      `range-candidate:receipt:${runId}`,
    ]);
    if (!Array.isArray(rows?.results) || rows.results.length > 1)
      throw Error("Acceptance receipt unavailable");
    if (rows.results.length === 1) {
      try {
        receipt = JSON.parse(rows.results[0].payload);
      } catch {
        throw Error("Acceptance receipt invalid");
      }
      break;
    }
    await pause(2000);
  }
  if (
    !receipt ||
    receipt.sourceSha !== sourceSha ||
    receipt.candidateId !== candidateVersionId ||
    receipt.runId !== runId ||
    receipt.leaseOwner !== leaseOwner ||
    receipt.accountId !== accountId ||
    receipt.operationId !== operationId ||
    receipt.uploadBytes !== 90_000_000 ||
    receipt.archived !== true ||
    receipt.retrieved !== true ||
    !uuid.test(receipt.intakeId ?? "") ||
    !uuid.test(receipt.materialVersionId ?? "") ||
    !/^[a-f0-9]{64}$/.test(receipt.originalSha256 ?? "") ||
    Object.keys(receipt).sort().join(",") !==
      "accountId,archived,candidateId,intakeId,leaseOwner,materialVersionId,operationId,originalSha256,retrieved,runId,sourceSha,uploadBytes"
  )
    throw Error("Acceptance receipt unconfirmed");
  await verify({ sourceSha, candidateVersionId });
  const result = {
    intakeId: receipt.intakeId,
    materialVersionId: receipt.materialVersionId,
    originalSha256: receipt.originalSha256,
    uploadBytes: receipt.uploadBytes,
    archived: true,
    retrieved: true,
  };
  await complete({ ...context, operationId, result });
  const confirmed = await readComplete({ ...context, operationId });
  if (
    confirmed?.intakeId !== result.intakeId ||
    confirmed?.materialVersionId !== result.materialVersionId ||
    confirmed?.originalSha256 !== result.originalSha256
  )
    throw Error("Acceptance completion unconfirmed");
  await unregisterOwner({
    accountId,
    expiresAt: registration.expiresAt,
    leaseOwner,
    assertLease,
  });
  await verify({ sourceSha, candidateVersionId });
  return {
    ...result,
    sourceSha,
    candidateVersionId,
    activeVersionId,
    runId,
    leaseOwner,
    actualCandidateVerified: true,
  };
}
