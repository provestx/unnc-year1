import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  runLargeProvisionRelease,
  safeProvisionFailure,
} from "../scripts/run-large-provision-release.mjs";

test("provision failure diagnostics retain safe status without exposing provider text", () => {
  assert.deepEqual(
    safeProvisionFailure({
      message: "secret request body",
      httpStatus: 403,
      serviceCodes: [10000, "secret", -1],
    }),
    {
      event: "large-provision-failure",
      httpStatus: 403,
      serviceCodes: [10000],
    },
  );
  assert.deepEqual(
    safeProvisionFailure(new Error("Worker baseline not confirmed")),
    {
      event: "large-provision-failure",
      reason: "Worker baseline not confirmed",
    },
  );
  assert.deepEqual(safeProvisionFailure(new Error("sensitive binding")), {
    event: "large-provision-failure",
  });
});

const sha = "a".repeat(40);
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
  GH_TOKEN: "fixture",
};
const before = {
  resources: {
    bindings: [],
    script_runtime: { assets: { foo: "retained", run_worker_first: true } },
  },
};
const after = {
  annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
  resources: {
    bindings: [
      ["PDF", "Pdf"],
      ["OFFICE", "Office"],
      ["IMAGE", "Image"],
    ].map(([name, type], i) => ({
      name: `LARGE_${name}_CONTAINER`,
      type: "durable_object_namespace",
      class_name: `Large${type}Container`,
      namespace_id: String(i),
    })),
    script_runtime: { assets: { foo: "retained", run_worker_first: true } },
  },
};
function fixture({ failCreate = false } = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  const events = [];
  let selected = false;
  const query = async (statement, params = []) => {
    const parsed = sql.prepare(statement);
    return {
      results: /^SELECT/.test(statement)
        ? parsed.all(...params)
        : (parsed.run(...params), []),
    };
  };
  const lock = async (action, owner) => {
    events.push(action);
    if (action === "acquire") {
      sql
        .prepare(
          "INSERT INTO study_writer_lease VALUES('study',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at",
        )
        .run(owner, Date.now() + 60000);
      return { held: true };
    }
    if (action === "release")
      sql.prepare("DELETE FROM study_writer_lease WHERE owner=?").run(owner);
    return { held: true };
  };
  const options = {
    env,
    query,
    lock,
    checkout: () => sha,
    verifySource: async () => events.push("source"),
    stage: async ({ checkpoint }) => {
      events.push("stage");
      await checkpoint({ phase: "image-build-starting" });
      return {
        sourceSha: sha,
        images: { pdf: "p", office: "o", image: "i" },
        featureSwitchChanged: false,
      };
    },
    upload: async ({ checkpoint }) => {
      events.push("upload");
      await checkpoint({
        phase: "candidate-bindings-verified",
        activeVersionId: "initial",
        candidateVersionId: "candidate",
      });
      return {
        candidateVersionId: "candidate",
        featureEnabled: false,
        trafficSelected: false,
      };
    },
    active: async () => ({
      id: selected ? "candidate" : "initial",
      version: selected ? after : before,
    }),
    candidate: async () => after,
    create: async ({ checkpoint }) => {
      events.push("create");
      await checkpoint({ phase: "container-create-starting" });
      if (failCreate) throw Error("response lost");
      return {
        applications: [{ kind: "pdf" }, { kind: "office" }, { kind: "image" }],
        featureEnabled: false,
      };
    },
    verifyApps: async () => events.push("verify-apps"),
    select: async () => {
      events.push("select");
      selected = true;
    },
    health: async () => {
      events.push("health");
      return {
        allPrivateContainersReady: true,
        uploadEnabled: false,
        fullUploadVerified: false,
      };
    },
  };
  return { options, events, sql };
}
test("one coordinated run checkpoints each phase and leaves uploads closed", async () => {
  const f = fixture();
  assert.deepEqual(await runLargeProvisionRelease(f.options), {
    containerHealthVerified: true,
    featureEnabled: false,
    migration0024Verified: false,
    fullUploadVerified: false,
  });
  assert.ok(f.events.indexOf("verify-apps") < f.events.indexOf("select"));
  assert.ok(f.events.indexOf("select") < f.events.indexOf("health"));
  assert.equal(
    JSON.parse(
      f.sql.prepare("SELECT payload FROM task_sync_state").get().payload,
    ).phase,
    "container-health-verified",
  );
  await assert.rejects(runLargeProvisionRelease(f.options), /checkpoint/);
  assert.equal(f.events.filter((event) => event === "stage").length, 1);
});
test("uncertain container creation blocks selection and later reruns", async () => {
  const f = fixture({ failCreate: true });
  await assert.rejects(runLargeProvisionRelease(f.options), /response lost/);
  assert.equal(
    JSON.parse(
      f.sql.prepare("SELECT payload FROM task_sync_state").get().payload,
    ).phase,
    "container-create-starting",
  );
  await assert.rejects(runLargeProvisionRelease(f.options), /checkpoint/);
  assert.equal(f.events.includes("select"), false);
});

test("changed candidate assets or enabled upload stop before container creation", async () => {
  for (const mutation of [
    (value) => {
      value.resources.script_runtime.assets.foo = "changed";
    },
    (value) => {
      value.resources.bindings.push({
        name: "LARGE_UPLOADS_ENABLED",
        type: "plain_text",
        text: "true",
      });
    },
  ]) {
    const f = fixture();
    const modified = structuredClone(after);
    mutation(modified);
    f.options.candidate = async () => modified;
    await assert.rejects(runLargeProvisionRelease(f.options));
    assert.equal(f.events.includes("create"), false);
    assert.equal(f.events.includes("select"), false);
  }
});

test("failed health leaves the closed version selected and blocks ordinary deployment", async () => {
  const f = fixture();
  f.options.health = async () => {
    throw Error("container not ready");
  };
  await assert.rejects(
    runLargeProvisionRelease(f.options),
    /container not ready/,
  );
  const record = JSON.parse(
    f.sql.prepare("SELECT payload FROM task_sync_state").get().payload,
  );
  assert.equal(record.phase, "container-health-failed");
  assert.equal(record.activeVersionId, "initial");
  assert.equal(record.candidateVersionId, "candidate");
  assert.equal((await f.options.active()).id, "candidate");
  const { assertNoUnfinishedLargeRelease } =
    await import("../scripts/large-release-interlock.mjs");
  await assert.rejects(
    assertNoUnfinishedLargeRelease({ query: f.options.query }),
    /reconciliation/,
  );
});
