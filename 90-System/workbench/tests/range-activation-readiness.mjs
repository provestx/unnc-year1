import test from "node:test";
import assert from "node:assert/strict";
import { checkRangeActivationReadiness } from "../scripts/range-activation-readiness.mjs";
const owner = "synthetic:lease",
  sha = "a".repeat(40),
  candidateId = "22222222-2222-4222-8222-222222222222";
const fixture = () => {
  const calls = [];
  const db = {};
  return {
    calls,
    input: {
      db,
      leaseOwner: owner,
      sourceRevision: sha,
      async assertLease(value) {
        assert.equal(value, owner);
        calls.push("lease");
      },
      async inspectMigration(actual, options) {
        assert.equal(actual, db);
        assert.deepEqual(options, {
          leaseOwner: owner,
          sourceRevision: sha,
          readOnly: true,
        });
        calls.push("0024");
        return {
          state: "already-applied-readback-confirmed",
          migration: "0024",
          sourceRevision: "b".repeat(40),
        };
      },
      async confirmFence(receipt) {
        assert.equal(receipt.leaseOwner, owner);
        calls.push("fence");
        return true;
      },
    },
  };
};
test("serial range readiness checks 0024 read-only but does not authorize activation", async () => {
  const f = fixture(),
    result = await checkRangeActivationReadiness(f.input);
  assert.deepEqual(f.calls, ["lease", "0024", "lease"]);
  assert.deepEqual(result, {
    migration0024Verified: true,
    parallelFenceVerified: null,
    remoteBrowserVerified: false,
    activationAuthorized: false,
  });
});
test("parallel readiness requires exact receipt, matching lease and verified fence", async () => {
  const f = fixture();
  await assert.rejects(
    checkRangeActivationReadiness({ ...f.input, requireParallel: true }),
    /cutover/,
  );
  await assert.rejects(
    checkRangeActivationReadiness({
      ...f.input,
      requireParallel: true,
      candidateVersionId: candidateId,
      cutoverReceipt: { leaseOwner: "other", sourceSha: sha, candidateId },
    }),
    /cutover/,
  );
  await assert.rejects(
    checkRangeActivationReadiness({
      ...f.input,
      requireParallel: true,
      candidateVersionId: candidateId,
      cutoverReceipt: {
        leaseOwner: owner,
        sourceSha: "b".repeat(40),
        candidateId,
      },
    }),
    /cutover/,
  );
  await assert.rejects(
    checkRangeActivationReadiness({
      ...f.input,
      requireParallel: true,
      candidateVersionId: candidateId,
      cutoverReceipt: { leaseOwner: owner, sourceSha: sha, candidateId },
      confirmFence: async () => false,
    }),
    /cutover/,
  );
  await assert.rejects(
    checkRangeActivationReadiness({
      ...f.input,
      requireParallel: true,
      candidateVersionId: candidateId,
      cutoverReceipt: {
        leaseOwner: owner,
        sourceSha: sha,
        candidateId: "11111111-1111-4111-8111-111111111111",
      },
    }),
    /cutover/,
  );
  assert.equal(
    (
      await checkRangeActivationReadiness({
        ...f.input,
        requireParallel: true,
        candidateVersionId: candidateId,
        cutoverReceipt: { leaseOwner: owner, sourceSha: sha, candidateId },
      })
    ).parallelFenceVerified,
    true,
  );
});
test("missing or uncertain migration and expired lease fail closed", async () => {
  const f = fixture();
  await assert.rejects(
    checkRangeActivationReadiness({
      ...f.input,
      inspectMigration: async () => ({ state: "unknown", migration: "0024" }),
    }),
    /0024/,
  );
  let checks = 0;
  await assert.rejects(
    checkRangeActivationReadiness({
      ...f.input,
      assertLease: async () => {
        if (++checks === 2) throw Error("lease lost");
      },
    }),
    /lease lost/,
  );
});
