import test from "node:test";
import assert from "node:assert/strict";
import {
  largeReleaseCloudflareAdapter,
  createLargeContainerApplications,
  verifyLargeContainerApplications,
} from "../scripts/large-release-cloudflare-adapter.mjs";
import {
  accountId,
  ReleaseOperationError,
} from "../scripts/release-backup.mjs";
const id = "11111111-1111-4111-8111-111111111111";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  UNNC_LEASE_OWNER: "synthetic-lease",
};
const base = "/workers/scripts/unncstudy-workbench";
test("fixed adapter reads the active baseline and uses strict inheritance for candidate upload", async () => {
  const calls = [];
  const read = async (route, init) => {
    calls.push({ route, init });
    if (route === `${base}/deployments`)
      return {
        deployments: [{ versions: [{ version_id: id, percentage: 100 }] }],
      };
    if (route === `${base}/versions/${id}`)
      return { resources: { bindings: [], script_runtime: { assets: {} } } };
    if (route === `${base}/versions`) return { items: [{ id }] };
    if (route === "/workers/scripts")
      return [{ id: "unncstudy-workbench", migration_tag: "v1" }];
    if (route === `${base}/versions?bindings_inherit=strict`) return { id };
    throw Error("unexpected request");
  };
  const adapter = largeReleaseCloudflareAdapter({
    env,
    read,
    checkpoint: async () => {},
    verifySource: async () => {},
  });
  const state = await adapter.readState();
  assert.equal(state.active.id, id);
  assert.equal(state.latestVersionId, id);
  assert.equal(state.migrationTag, "v1");
  await adapter.postCandidate({
    bytes: new Uint8Array([1]),
    contentType: "multipart/form-data; boundary=synthetic",
    strictInheritance: true,
  });
  assert.equal(calls.at(-1).route, `${base}/versions?bindings_inherit=strict`);
  assert.equal(calls.at(-1).init.method, "POST");
  await assert.rejects(
    adapter.postCandidate({
      bytes: new Uint8Array([1]),
      contentType: "multipart/form-data; boundary=x",
      strictInheritance: false,
    }),
  );
});
test("adapter refuses non-dispatch and missing durable coordination dependencies", () => {
  assert.throws(() =>
    largeReleaseCloudflareAdapter({
      env: { ...env, GITHUB_EVENT_NAME: "push" },
      checkpoint() {},
      verifySource() {},
    }),
  );
  assert.throws(() =>
    largeReleaseCloudflareAdapter({ env, verifySource() {} }),
  );
});
test("container creation uses fixed provider calls with a durable checkpoint and exact readback", async () => {
  const kinds = ["pdf", "office", "image"],
    classes = [
      "LargePdfContainer",
      "LargeOfficeContainer",
      "LargeImageContainer",
    ];
  const bindings = kinds.map((kind, i) => ({
    name: `LARGE_${kind.toUpperCase()}_CONTAINER`,
    type: "durable_object_namespace",
    class_name: classes[i],
    namespace_id: String(i + 1).repeat(32),
  }));
  const version = { resources: { bindings } },
    images = Object.fromEntries(
      kinds.map((kind) => [
        kind,
        `registry.cloudflare.com/${accountId}/unnc-${kind}@sha256:${"a".repeat(64)}`,
      ]),
    );
  const records = [],
    saved = new Map(),
    requests = [];
  const read = async (route, init) => {
    requests.push(route);
    if (init?.method === "POST") {
      const item = JSON.parse(init.body),
        id = `app-${saved.size + 1}`;
      saved.set(id, { ...item, id });
      return { id };
    }
    return saved.get(route.split("/").at(-1));
  };
  const options = {
    env,
    version,
    images,
    read,
    assertLease: async () => {},
    assertAvailable: async (specs) => assert.equal(specs.length, 3),
    checkpoint: async (row) => records.push(row),
  };
  const result = await createLargeContainerApplications(options);
  assert.equal(result.applications.length, 3);
  assert.equal(result.readyVerified, false);
  assert.equal(result.featureEnabled, false);
  assert.equal(
    requests.filter((route) => route === "/containers/applications").length,
    3,
  );
  assert.equal(
    records.filter((row) => row.phase === "container-verified").length,
    3,
  );
  await verifyLargeContainerApplications({
    version,
    images,
    applications: result.applications,
    read,
  });
  saved.get("app-1").configuration.image = "wrong-image";
  await assert.rejects(
    verifyLargeContainerApplications({
      version,
      images,
      applications: result.applications,
      read,
    }),
    /changed before selection/,
  );
  const uncertain = [],
    failed = {
      ...options,
      checkpoint: async (row) => uncertain.push(row),
      read: async () => {
        throw Error("response lost");
      },
    };
  await assert.rejects(createLargeContainerApplications(failed));
  assert.deepEqual(
    uncertain.map((row) => row.phase),
    ["container-create-starting"],
  );
  assert.match(uncertain[0].requestSha256, /^[a-f0-9]{64}$/);
  const rejected = [];
  const providerError = Object.assign(new ReleaseOperationError("private"), {
    httpStatus: 400,
    serviceCodes: [1001, "private", 1001],
  });
  let postCount = 0;
  await assert.rejects(
    createLargeContainerApplications({
      ...options,
      checkpoint: async (row) => rejected.push(row),
      read: async () => {
        postCount++;
        throw providerError;
      },
    }),
    (error) => error === providerError,
  );
  assert.equal(postCount, 1);
  assert.deepEqual(
    rejected.map((row) => row.phase),
    ["container-create-starting", "container-create-rejected"],
  );
  assert.equal(rejected[1].requestSha256, rejected[0].requestSha256);
  assert.equal(rejected[1].httpStatus, 400);
  assert.deepEqual(rejected[1].providerCodes, [1001]);
  const denied = [];
  let deniedCalls = 0;
  await assert.rejects(
    createLargeContainerApplications({
      ...options,
      checkpoint: async (row) => denied.push(row),
      read: async () => {
        deniedCalls++;
        throw Object.assign(new ReleaseOperationError("forbidden"), {
          httpStatus: 403,
          serviceCodes: [10000],
        });
      },
    }),
  );
  assert.equal(deniedCalls, 1);
  assert.equal(denied.at(-1).httpStatus, 403);
  assert.equal(denied.at(-1).phase, "container-create-rejected");
});
