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
