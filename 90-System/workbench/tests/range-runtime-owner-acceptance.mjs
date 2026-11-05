import test from "node:test";
import assert from "node:assert/strict";
import { verifyRuntimeOwnerCandidateAcceptance } from "../scripts/range-runtime-owner-acceptance.mjs";
const sha = "a".repeat(40),
  candidate = "11111111-1111-4111-8111-111111111111",
  active = "22222222-2222-4222-8222-222222222222",
  owner = "33333333-3333-4333-8333-333333333333",
  course = "44444444-4444-4444-8444-444444444444",
  operation = "55555555-5555-4555-8555-555555555555";
function fixture(path = "/api/local/v2/intake/large-part") {
  const expressions = [],
    states = [
      { state: "waiting", sequence: 1, path },
      { state: "waiting", sequence: 2, path },
      {
        state: "done",
        sequence: 2,
        path: null,
        result: {
          uploadBytes: 100_000_000,
          archived: true,
          retrieved: true,
          intakeId: operation,
          materialVersionId: operation,
          originalSha256: "b".repeat(64),
        },
      },
    ];
  let verifications = 0,
    completed = 0,
    closed = false,
    unregistered = 0;
  const browser = {
    async evaluate(expression) {
      expressions.push(expression);
      if (expression.includes("/auth/me"))
        return { id: owner, username: "provest", role: "user" };
      return true;
    },
    async openHandle(expression) {
      expressions.push(expression);
      return "handle";
    },
    async invoke(_handle, method) {
      expressions.push(`invoke:${method}`);
      return method === "status" ? states.shift() : true;
    },
    async release() {},
    close() {
      closed = true;
    },
  };
  const input = {
    endpoint: "http://127.0.0.1:9222",
    sourceSha: sha,
    candidateVersionId: candidate,
    activeVersionId: active,
    leaseOwner: "release:123",
    runId: "123",
    courseId: course,
    assertLease: async () => {},
    open: async () => browser,
    registerOwner: async () => ({
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
    unregisterOwner: async () => {
      unregistered++;
    },
    registerOperation: async () => operation,
    complete: async () => {
      completed++;
    },
    readCompletion: async () => ({
      intakeId: operation,
      materialVersionId: operation,
      originalSha256: "b".repeat(64),
    }),
    makeRouteAssertion: () => async () => {
      verifications++;
    },
    pause: async () => {},
    buildScript: async () =>
      "var UNNCRuntimeAcceptance={startRuntimeAcceptance(){}};",
  };
  return {
    input,
    expressions,
    get: () => ({ verifications, completed, closed, unregistered }),
  };
}
test("runtime-only controller verifies each mutation and returns only noncredential receipt", async () => {
  const f = fixture();
  const result = await verifyRuntimeOwnerCandidateAcceptance(f.input);
  assert.equal(result.actualCandidateVerified, true);
  assert.deepEqual(f.get(), {
    verifications: 3,
    completed: 1,
    closed: true,
    unregistered: 1,
  });
  assert.equal(
    f.expressions.some((item) =>
      /document\.cookie|csrfToken|Network\.enable|Fetch\.enable|Storage\./.test(
        item,
      ),
    ),
    false,
  );
});
test("unexpected browser mutation cannot receive a permit or complete", async () => {
  const f = fixture("/api/local/v2/admin/maintenance");
  await assert.rejects(
    verifyRuntimeOwnerCandidateAcceptance(f.input),
    /request unconfirmed/,
  );
  assert.equal(
    f.expressions.some((item) => item === "invoke:permit"),
    false,
  );
  assert.equal(f.get().completed, 0);
  assert.equal(f.get().closed, true);
});
