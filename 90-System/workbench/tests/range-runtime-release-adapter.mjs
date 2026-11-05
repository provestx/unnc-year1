import test from "node:test";
import assert from "node:assert/strict";
import { runtimeCandidateVerifier } from "../scripts/run-large-activation-release.mjs";

const courseId = "44444444-4444-4444-8444-444444444444";
test("publisher hands exact staged context to the same-host browser verifier", async () => {
  const context = {
    sourceSha: "a".repeat(40),
    candidateVersionId: "11111111-1111-4111-8111-111111111111",
    runId: "42",
    leaseOwner: "release:42",
    assertLease: () => {},
  };
  let received;
  const verify = runtimeCandidateVerifier(
    {
      RANGE_OWNER_BROWSER_ENDPOINT: "http://127.0.0.1:9222/",
      RANGE_OWNER_COURSE_ID: courseId,
    },
    async (input) => {
      received = input;
      return { actualCandidateVerified: true };
    },
  );
  assert.equal((await verify(context)).actualCandidateVerified, true);
  assert.deepEqual(received, {
    ...context,
    endpoint: "http://127.0.0.1:9222/",
    courseId,
  });
});
test("missing or remote browser stays blocked", () => {
  assert.equal(runtimeCandidateVerifier({}), undefined);
  assert.throws(
    () =>
      runtimeCandidateVerifier({
        RANGE_OWNER_BROWSER_ENDPOINT: "http://remote.example:9222/",
        RANGE_OWNER_COURSE_ID: courseId,
      }),
    /Local owner browser/,
  );
  assert.throws(
    () =>
      runtimeCandidateVerifier({
        RANGE_OWNER_BROWSER_ENDPOINT: "http://127.0.0.1:9222/",
      }),
    /Local owner browser/,
  );
});
