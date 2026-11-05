import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
const candidateId = "11111111-1111-4111-8111-111111111111",
  sourceSha = "a".repeat(40);
const handoff = {
  candidateId,
  sourceSha,
  backupSha256: "b".repeat(64),
  artifactId: "42",
  runId: "43",
  leaseOwner: "release:43",
};
test("owner cutover sends exact handoff once to the pinned candidate", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./lib/intake/owner-dispatch-cutover.ts";',
  });
  let calls = 0;
  const result = await api.installOwnerDispatchCutover(
    JSON.stringify({ event: "scan-cutover-await-owner", handoff }),
    "synthetic-csrf",
    async (url, init) => {
      calls++;
      assert.equal(url, "/api/local/v2/admin/dispatch-cutover");
      assert.equal(
        init.headers["Cloudflare-Workers-Version-Overrides"],
        `unncstudy-workbench="${candidateId}"`,
      );
      assert.equal(init.headers["X-Workbench-CSRF"], "synthetic-csrf");
      assert.deepEqual(JSON.parse(init.body), handoff);
      return Response.json(
        { installed: true, versionId: candidateId },
        {
          headers: {
            "X-Workbench-Worker-Version": candidateId,
            "X-Workbench-Commit": sourceSha,
          },
        },
      );
    },
  );
  assert.deepEqual(result, { installed: true });
  assert.equal(calls, 1);
});
test("owner cutover refuses invalid handoff and does not repeat unknown or misrouted writes", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./lib/intake/owner-dispatch-cutover.ts";',
  });
  let calls = 0;
  const request = async () => {
    calls++;
    throw Error("uncertain");
  };
  await assert.rejects(
    api.installOwnerDispatchCutover(
      JSON.stringify({ ...handoff, unexpected: true }),
      "synthetic-csrf",
      request,
    ),
  );
  assert.equal(calls, 0);
  await assert.rejects(
    api.installOwnerDispatchCutover(
      JSON.stringify(handoff),
      "synthetic-csrf",
      request,
    ),
  );
  assert.equal(calls, 1);
  await assert.rejects(
    api.installOwnerDispatchCutover(
      JSON.stringify(handoff),
      "synthetic-csrf",
      async () =>
        Response.json(
          { installed: true, versionId: candidateId },
          {
            headers: {
              "X-Workbench-Worker-Version":
                "22222222-2222-4222-8222-222222222222",
              "X-Workbench-Commit": sourceSha,
            },
          },
        ),
    ),
    /unconfirmed/,
  );
});
