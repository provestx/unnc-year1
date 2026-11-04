import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { runLargeActivation } from "../scripts/run-large-activation-release.mjs";
import {
  assertNoUnfinishedLargeRelease,
  largeReleaseCheckpointKey,
} from "../scripts/large-release-interlock.mjs";

const sha = "a".repeat(40),
  closed = "11111111-1111-4111-8111-111111111111",
  enabled = "22222222-2222-4222-8222-222222222222";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: sha,
  EXPECTED_RELEASE_SHA: sha,
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
  GH_TOKEN: "synthetic",
};
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  const version = {
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    resources: {
      script_runtime: { assets: { hash: "synthetic", run_worker_first: true } },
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
        {
          name: "STAGE2_MAINTENANCE_ENABLED",
          type: "plain_text",
          text: "true",
        },
      ],
    },
  };
  const candidate = structuredClone(version);
  for (const name of [
    "LARGE_UPLOADS_ENABLED",
    "LARGE_OFFICE_UPLOADS_ENABLED",
    "LARGE_IMAGE_UPLOADS_ENABLED",
  ])
    candidate.resources.bindings.push({
      name,
      type: "plain_text",
      text: "true",
    });
  const checkpoint = {
    phase: "container-health-verified",
    sourceSha: sha,
    candidateVersionId: closed,
    images: {},
    applications: [{}, {}, {}],
  };
  db.prepare("INSERT INTO task_sync_state VALUES(?,?)").run(
    largeReleaseCheckpointKey,
    JSON.stringify(checkpoint),
  );
  const query = async (sql, params = []) => {
    const s = db.prepare(sql);
    return {
      results: /^SELECT/.test(sql) ? s.all(...params) : (s.run(...params), []),
    };
  };
  let selected = false,
    posts = 0;
  const args = {
    env,
    query,
    checkout: () => sha,
    verifySource: async () => {},
    lock: async (action, owner) => {
      if (action === "acquire") {
        db.prepare("INSERT INTO study_writer_lease VALUES('study',?,?)").run(
          owner,
          Date.now() + 60000,
        );
        return { held: true };
      }
      if (action === "release")
        db.prepare("DELETE FROM study_writer_lease").run();
      return { held: true };
    },
    readActive: async () => ({
      id: selected ? enabled : closed,
      version: structuredClone(selected ? candidate : version),
    }),
    dbFactory: async () => ({}),
    migration: async (_db, options) => {
      assert.equal(options.readOnly, true);
      return {
        state: "already-applied-readback-confirmed",
        migration: "0024",
        sourceRevision: sha,
      };
    },
    verifyApps: async () => {},
    health: async () => ({
      allPrivateContainersReady: true,
      uploadEnabled: false,
      fullUploadVerified: false,
    }),
    build: async () => ({
      deployable: false,
      activeVersionId: closed,
      bytes: new Uint8Array([1]),
      contentType: "multipart/form-data; boundary=synthetic",
    }),
    post: async () => {
      posts++;
      return { id: enabled };
    },
    readCandidate: async () => structuredClone(candidate),
    select: async () => {
      selected = true;
    },
    request: async () => ({ status: 200 }),
  };
  return {
    args,
    candidate,
    query,
    checkpoint: async () =>
      JSON.parse(
        (
          await query("SELECT payload FROM task_sync_state WHERE id=?", [
            largeReleaseCheckpointKey,
          ])
        ).results[0].payload,
      ),
    posts: () => posts,
  };
}
test("activates only after read-only preflight and records final state", async () => {
  const x = fixture();
  assert.deepEqual(await runLargeActivation(x.args), {
    sourceSha: sha,
    candidateVersionId: enabled,
    featureEnabled: true,
    fullUploadVerified: false,
  });
  assert.equal((await x.checkpoint()).phase, "activation-verified");
  await assertNoUnfinishedLargeRelease({ query: x.query });
  assert.equal(x.posts(), 1);
});
test("uncertain upload is not retried and blocks ordinary deployment", async () => {
  const x = fixture();
  x.args.post = async () => {
    throw Error("lost response");
  };
  await assert.rejects(runLargeActivation(x.args));
  assert.equal((await x.checkpoint()).phase, "activation-upload-starting");
  await assert.rejects(assertNoUnfinishedLargeRelease({ query: x.query }));
  await assert.rejects(runLargeActivation(x.args));
});
test("changed maintenance or failed health prevents selection", async () => {
  const x = fixture();
  x.candidate.resources.bindings.find(
    (x) => x.name === "STAGE2_MAINTENANCE_ENABLED",
  ).text = "false";
  let selected = false;
  x.args.select = async () => {
    selected = true;
  };
  await assert.rejects(runLargeActivation(x.args), /candidate readback/);
  assert.equal(selected, false);
  assert.equal((await x.checkpoint()).phase, "activation-uploaded");
  const y = fixture();
  y.args.health = async () => ({ allPrivateContainersReady: false });
  await assert.rejects(runLargeActivation(y.args));
  assert.equal(y.posts(), 0);
});
test("uncertain selection retains durable intent", async () => {
  const x = fixture();
  x.args.select = async () => {
    throw Error("unknown");
  };
  await assert.rejects(runLargeActivation(x.args), /selection outcome/);
  assert.equal((await x.checkpoint()).phase, "activation-selection-starting");
  await assert.rejects(assertNoUnfinishedLargeRelease({ query: x.query }));
});
test("homepage failure keeps activation unresolved after selection", async () => {
  const x = fixture();
  x.args.request = async () => ({ status: 503 });
  await assert.rejects(runLargeActivation(x.args), /homepage unavailable/);
  assert.equal((await x.checkpoint()).phase, "activation-selection-starting");
  await assert.rejects(assertNoUnfinishedLargeRelease({ query: x.query }));
});
