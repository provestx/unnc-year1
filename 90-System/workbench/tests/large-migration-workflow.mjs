import test from "node:test";
import assert from "node:assert/strict";
import { runLargeMigration } from "../scripts/large-upload-0024-workflow.mjs";

const sha = "a".repeat(40);
function fixture() {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    EXPECTED_RELEASE_SHA: sha,
    GITHUB_RUN_ATTEMPT: "1",
    UNNC_LEASE_OWNER: "synthetic-lease",
  };
  const version = {
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    resources: {
      bindings: [
        ["PDF", "Pdf"],
        ["OFFICE", "Office"],
        ["IMAGE", "Image"],
      ].map(([name, cls]) => ({
        name: `LARGE_${name}_CONTAINER`,
        type: "durable_object_namespace",
        class_name: `Large${cls}Container`,
        namespace_id: name,
      })),
    },
  };
  const calls = [];
  const args = {
    env,
    active: async () => ({ id: "synthetic", version }),
    assertInterlock: async () => {
      calls.push("interlock");
    },
    lock: async () => {
      calls.push("lease");
    },
    database: async () => ({}),
    verifySource: async () => {},
    migrate: async (_db, options) => {
      calls.push("migrate");
      return options;
    },
  };
  return { env, version, calls, args };
}
test("migration uses closed matching source, lease and new-only mode", async () => {
  const x = fixture();
  assert.deepEqual(await runLargeMigration(x.args), {
    sourceRevision: sha,
    leaseOwner: "synthetic-lease",
    requireNew: true,
  });
  assert.deepEqual(x.calls, ["lease", "interlock", "lease", "migrate"]);
});
test("rejects unsafe input, changing version and failed guards before migration", async () => {
  for (const mutate of [
    (x) => {
      x.env.GITHUB_RUN_ATTEMPT = "2";
    },
    (x) => {
      x.env.EXPECTED_RELEASE_SHA = "b".repeat(40);
    },
    (x) => {
      x.version.resources.bindings.push({
        name: "LARGE_UPLOADS_ENABLED",
        type: "plain_text",
        text: "true",
      });
    },
    (x) => {
      x.args.assertInterlock = async () => {
        throw Error("unfinished");
      };
    },
    (x) => {
      let n = 0;
      x.args.active = async () => ({ id: String(++n), version: x.version });
    },
  ]) {
    const x = fixture();
    mutate(x);
    await assert.rejects(runLargeMigration(x.args));
    assert.equal(x.calls.includes("migrate"), false);
  }
});
