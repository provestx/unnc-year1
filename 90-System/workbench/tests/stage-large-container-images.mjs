import test from "node:test";
import assert from "node:assert/strict";
import { stageLargeContainerImages } from "../scripts/stage-large-container-images.mjs";
import { accountId } from "../scripts/release-backup.mjs";

const sha = "a".repeat(40);
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: sha,
  EXPECTED_RELEASE_SHA: sha,
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
};
const names = [
  "LargePdfContainer",
  "LargeOfficeContainer",
  "LargeImageContainer",
];
function fixture() {
  const calls = [],
    records = [];
  let disposed = 0;
  const proposal = {
    sourceSha: sha,
    deployable: false,
    featureEnabled: false,
    containers: names.map((class_name) => ({
      class_name,
      image_build_context: `/tmp/${class_name}`,
      image: `/tmp/${class_name}/Dockerfile`,
      instance_type: "basic",
      max_instances: 1,
    })),
  };
  return {
    proposal,
    calls,
    records,
    get disposed() {
      return disposed;
    },
    opts: {
      env,
      prepare: async () => ({ proposal, dispose: () => disposed++ }),
      run: async (args) => calls.push(args),
      log: (x) => records.push(JSON.parse(x)),
      assertLease: async () => {},
    },
  };
}
test("stages three SHA-scoped images without deploying or enabling the Worker", async () => {
  const f = fixture();
  const result = await stageLargeContainerImages(f.opts);
  assert.deepEqual(result, {
    sourceSha: sha,
    imageCommandsCompleted: true,
    registryReadbackVerified: false,
    workerDeployed: false,
    featureSwitchChanged: false,
  });
  assert.equal(f.disposed, 1);
  assert.equal(f.calls.length, 3);
  for (const [index, args] of f.calls.entries()) {
    assert.deepEqual(args.slice(0, 3), [
      "containers",
      "build",
      `/tmp/${names[index]}`,
    ]);
    assert.ok(args.includes("--push"));
    assert.ok(args.includes("--env-file"));
    assert.match(args[args.indexOf("--tag") + 1], new RegExp(`:${sha}-123$`));
  }
});
test("rejects non-dispatch, wrong revision, and workflow retries before preparation", async () => {
  for (const change of [
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_SHA: "b".repeat(40) },
    { GITHUB_RUN_ATTEMPT: "2" },
  ]) {
    const f = fixture();
    let prepared = false;
    await assert.rejects(
      stageLargeContainerImages({
        ...f.opts,
        env: { ...env, ...change },
        prepare: async () => {
          prepared = true;
        },
      }),
    );
    assert.equal(prepared, false);
  }
});
test("rejects invalid config before pushing any image", async () => {
  const f = fixture();
  f.proposal.containers[2].max_instances = 2;
  await assert.rejects(stageLargeContainerImages(f.opts), /configuration/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.disposed, 1);
});
test("stops on an uncertain push or a lost lease and never retries", async () => {
  for (const failure of ["push", "lease"]) {
    const f = fixture();
    let count = 0;
    f.opts.assertLease = async () => {
      if (failure === "lease" && ++count === 2) throw Error("lease lost");
    };
    f.opts.run = async (args) => {
      f.calls.push(args);
      if (failure === "push" && f.calls.length === 2)
        throw Error("unknown response");
    };
    await assert.rejects(stageLargeContainerImages(f.opts));
    assert.equal(f.calls.length, failure === "push" ? 2 : 1);
    assert.equal(f.disposed, 1);
  }
});
test("digest mode records each pushed image and stops on missing digest", async () => {
  const f = fixture(),
    checkpoints = [];
  const readDigest = async (_tag, kind) =>
    `registry.cloudflare.com/${accountId}/unnc-${kind}@sha256:${"a".repeat(64)}`;
  const result = await stageLargeContainerImages({
    ...f.opts,
    collectDigests: true,
    readDigest,
    checkpoint: async (item) => checkpoints.push(item),
  });
  assert.deepEqual(Object.keys(result.images).sort(), [
    "image",
    "office",
    "pdf",
  ]);
  assert.deepEqual(
    checkpoints.map((row) => row.phase),
    [
      "image-build-starting",
      "image-built",
      "image-build-starting",
      "image-built",
      "image-build-starting",
      "image-built",
    ],
  );
  const bad = fixture(),
    events = [];
  await assert.rejects(
    stageLargeContainerImages({
      ...bad.opts,
      collectDigests: true,
      readDigest: async () => "unsafe:latest",
      checkpoint: async (row) => events.push(row),
    }),
  );
  assert.equal(bad.calls.length, 1);
  assert.deepEqual(
    events.map((row) => row.phase),
    ["image-build-starting"],
  );
});
