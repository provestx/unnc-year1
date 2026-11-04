import test from "node:test";
import assert from "node:assert/strict";
import { checkLargeActivation } from "../scripts/large-activation-preflight.mjs";

const sha = "a".repeat(40),
  id = "11111111-1111-4111-8111-111111111111";
function fixture() {
  const active = {
    id,
    version: {
      annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
      resources: {
        bindings: [
          ...[
            ["PDF", "Pdf"],
            ["OFFICE", "Office"],
            ["IMAGE", "Image"],
          ].map(([name, cls]) => ({
            name: `LARGE_${name}_CONTAINER`,
            type: "durable_object_namespace",
            class_name: `Large${cls}Container`,
            namespace_id: name,
          })),
          {
            name: "MATERIAL_ORIGINALS",
            type: "r2_bucket",
            bucket_name: "synthetic",
          },
        ],
      },
    },
  };
  const checkpoint = {
    phase: "container-health-verified",
    sourceSha: sha,
    candidateVersionId: id,
    images: {},
    applications: [{}, {}, {}],
  };
  const migration = {
    state: "already-applied-readback-confirmed",
    migration: "0024",
    sourceRevision: sha,
  };
  const health = {
    allPrivateContainersReady: true,
    uploadEnabled: false,
    fullUploadVerified: false,
  };
  return {
    active,
    checkpoint,
    migration,
    health,
    args: {
      sha,
      assertLease: async () => {},
      verifySource: async () => {},
      readActive: async () => structuredClone(active),
      readCheckpoint: async () => structuredClone(checkpoint),
      readMigration: async () => migration,
      verifyApps: async () => {},
      checkHealth: async () => health,
    },
  };
}
test("requires matching closed version, migration, applications and current health", async () => {
  const f = fixture();
  assert.deepEqual(await checkLargeActivation(f.args), {
    sourceSha: sha,
    activeVersionId: id,
    readyForCandidatePreparation: true,
  });
  for (const change of [
    (x) => {
      x.checkpoint.candidateVersionId = "different";
    },
    (x) => {
      x.migration.state = "applied-readback-confirmed";
    },
    (x) => {
      x.migration.sourceRevision = "b".repeat(40);
    },
    (x) => {
      x.health.allPrivateContainersReady = false;
    },
    (x) => {
      x.active.version.resources.bindings.push({
        name: "LARGE_UPLOADS_ENABLED",
        type: "plain_text",
        text: "true",
      });
    },
    (x) => {
      x.active.version.resources.bindings.pop();
    },
  ]) {
    const x = fixture();
    change(x);
    await assert.rejects(checkLargeActivation(x.args));
  }
});
test("rejects changed active state or checkpoint and failed lease", async () => {
  for (const field of ["readActive", "readCheckpoint"]) {
    const x = fixture(),
      original = x.args[field];
    let count = 0;
    x.args[field] = async () => {
      const value = await original();
      if (++count === 2) value.changed = true;
      return value;
    };
    if (field === "readActive")
      x.args[field] = async () => {
        const value = await original();
        if (++count === 2) value.version.resources.changed = true;
        return value;
      };
    await assert.rejects(checkLargeActivation(x.args), /changed/);
  }
  const x = fixture();
  x.args.assertLease = async () => {
    throw Error("lease lost");
  };
  await assert.rejects(checkLargeActivation(x.args), /lease lost/);
});
