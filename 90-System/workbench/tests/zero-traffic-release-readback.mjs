import test from "node:test";
import assert from "node:assert/strict";
import { readZeroTrafficCandidate } from "../scripts/release-retained-upload.mjs";

const oldId = "11111111-1111-4111-8111-111111111111";
const newId = "22222222-2222-4222-8222-222222222222";
const resource = {
  resources: { bindings: [], script_runtime: { assets: {} } },
};
function readWith(versions) {
  return async (path) =>
    path.endsWith("/deployments") ? { deployments: [{ versions }] } : resource;
}
test("zero-traffic readback requires exact old and candidate versions", async () => {
  const exact = [
    { version_id: oldId, percentage: 100 },
    { version_id: newId, percentage: 0 },
  ];
  const read = readWith(exact);
  const result = await readZeroTrafficCandidate(oldId, newId, read);
  assert.equal(result.active.id, oldId);
  assert.equal(result.candidate.id, newId);
  for (const versions of [
    [exact[0]],
    [
      { version_id: oldId, percentage: 99 },
      { version_id: newId, percentage: 1 },
    ],
    [
      ...exact,
      { version_id: "33333333-3333-4333-8333-333333333333", percentage: 0 },
    ],
    [exact[0], exact[0]],
  ])
    await assert.rejects(
      readZeroTrafficCandidate(oldId, newId, readWith(versions)),
    );
  let deploymentReads = 0;
  await assert.rejects(
    readZeroTrafficCandidate(oldId, newId, async (path) => {
      if (!path.endsWith("/deployments")) return resource;
      deploymentReads++;
      return {
        deployments: [{ versions: deploymentReads === 1 ? exact : [exact[0]] }],
      };
    }),
  );
  await assert.rejects(readZeroTrafficCandidate(oldId, oldId, read));
  await assert.rejects(
    readZeroTrafficCandidate(oldId, newId, async (path) =>
      path.endsWith("/deployments")
        ? { deployments: [{ versions: exact }] }
        : {},
    ),
  );
});

test("staging is journaled under the shared lease and never retries an uncertain write", async () => {
  const { stageZeroTrafficCandidate } =
    await import("../scripts/release-retained-upload.mjs");
  const calls = [];
  let staged = false;
  const read = async (path) =>
    path.endsWith("/deployments")
      ? {
          deployments: [
            {
              versions: staged
                ? [
                    { version_id: oldId, percentage: 100 },
                    { version_id: newId, percentage: 0 },
                  ]
                : [{ version_id: oldId, percentage: 100 }],
            },
          ],
        }
      : resource;
  const options = {
    activeId: oldId,
    candidateId: newId,
    config: "synthetic.json",
    read,
    assertLease: async () => calls.push("lease"),
    assertBackup: async () => calls.push("backup"),
    assertMaintenance: async () => calls.push("maintenance"),
    verifyCandidate: async () => calls.push("candidate"),
    recordDispatch: async () => calls.push("journal"),
    run: async (args) => {
      calls.push("deploy");
      assert.deepEqual(args.slice(0, 4), [
        "versions",
        "deploy",
        `${oldId}@100%`,
        `${newId}@0%`,
      ]);
      staged = true;
    },
  };
  const result = await stageZeroTrafficCandidate(options);
  assert.equal(result.candidate.id, newId);
  assert.deepEqual(calls, [
    "lease",
    "backup",
    "maintenance",
    "candidate",
    "journal",
    "lease",
    "maintenance",
    "backup",
    "deploy",
    "lease",
  ]);
  staged = false;
  calls.length = 0;
  await assert.rejects(
    stageZeroTrafficCandidate({
      ...options,
      assertBackup: async () => {
        throw Error("backup missing");
      },
    }),
  );
  assert.equal(calls.includes("deploy"), false);
  calls.length = 0;
  await assert.rejects(
    stageZeroTrafficCandidate({
      ...options,
      run: async () => {
        calls.push("deploy");
        throw Error("uncertain");
      },
    }),
  );
  assert.equal(calls.filter((x) => x === "deploy").length, 1);
  await assert.rejects(
    stageZeroTrafficCandidate({ ...options, recordDispatch: undefined }),
  );
  assert.equal(staged, false);
});
