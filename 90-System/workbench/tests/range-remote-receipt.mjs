import test from "node:test";
import assert from "node:assert/strict";
import { verifyRemoteReceipt } from "../scripts/range-remote-receipt.mjs";
const sourceSha = "a".repeat(40),
  candidateVersionId = "11111111-1111-4111-8111-111111111111",
  activeVersionId = "22222222-2222-4222-8222-222222222222",
  accountId = "33333333-3333-4333-8333-333333333333",
  operationId = "44444444-4444-4444-8444-444444444444",
  intakeId = "55555555-5555-4555-8555-555555555555",
  materialVersionId = "66666666-6666-4666-8666-666666666666",
  runId = "42",
  leaseOwner = "release:42",
  originalSha256 = "b".repeat(64);
function fixture(change = {}) {
  let completeCount = 0,
    unregisterCount = 0,
    routes = 0;
  const receipt = {
    sourceSha,
    candidateId: candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    operationId,
    intakeId,
    materialVersionId,
    originalSha256,
    uploadBytes: 100000000,
    archived: true,
    retrieved: true,
    ...change,
  };
  return {
    input: {
      sourceSha,
      candidateVersionId,
      activeVersionId,
      runId,
      leaseOwner,
      assertLease: async () => {},
      query: async (sql) =>
        sql.startsWith("SELECT u.id")
          ? { results: [{ id: accountId }] }
          : { results: [{ payload: JSON.stringify(receipt) }] },
      route: () => async () => {
        routes++;
      },
      recover: async () => null,
      registerOwner: async () => ({ expiresAt: "2030-01-01T00:00:00.000Z" }),
      register: async () => operationId,
      complete: async () => {
        completeCount++;
      },
      readComplete: async () => ({
        intakeId,
        materialVersionId,
        originalSha256,
      }),
      unregisterOwner: async () => {
        unregisterCount++;
      },
      announce: () => {},
    },
    counts: () => ({ completeCount, unregisterCount, routes }),
  };
}
test("publisher binds remote receipt to run, version, lease and stored original", async () => {
  const f = fixture();
  const result = await verifyRemoteReceipt(f.input);
  assert.equal(result.actualCandidateVerified, true);
  assert.deepEqual(f.counts(), {
    completeCount: 1,
    unregisterCount: 1,
    routes: 3,
  });
});
test("publisher rejects receipt from a different release before completion", async () => {
  const f = fixture({ runId: "43" });
  await assert.rejects(verifyRemoteReceipt(f.input), /receipt unconfirmed/);
  assert.equal(f.counts().completeCount, 0);
});
test("publisher refuses a completion that cannot be read back", async () => {
  const f = fixture();
  f.input.readComplete = async () => null;
  await assert.rejects(verifyRemoteReceipt(f.input), /completion unconfirmed/);
  assert.equal(f.counts().unregisterCount, 0);
});

test("publisher reuses a recovered operation without registering or uploading again", async () => {
  const f = fixture();
  let registered = false;
  f.input.registerOwner = async () => {
    registered = true;
    throw Error("unexpected registration");
  };
  f.input.recover = async () => ({
    intakeId,
    materialVersionId,
    originalSha256,
    uploadBytes: 100_000_000,
    archived: true,
    retrieved: true,
    previousRunId: "41",
  });
  const result = await verifyRemoteReceipt(f.input);
  assert.equal(result.previousRunId, "41");
  assert.equal(result.actualCandidateVerified, true);
  assert.equal(registered, false);
});
