import test from "node:test";
import assert from "node:assert/strict";
import {
  bindingDeclarations,
  releaseVariables,
} from "../scripts/release-candidate-config.mjs";
import { serializeLargeWorkerCandidate } from "../scripts/serialize-large-worker-candidate.mjs";
import { coordinateLargeWorkerCandidate } from "../scripts/coordinate-large-worker-candidate.mjs";
import {
  prepareContainerApplicationRequests,
  verifyPrivateContainerReadiness,
} from "../scripts/large-container-application-candidate.mjs";
import { accountId } from "../scripts/release-backup.mjs";

const sha = "a".repeat(40),
  oldId = "11111111-1111-4111-8111-111111111111",
  newId = "22222222-2222-4222-8222-222222222222";
const names = [
  ["LARGE_PDF_CONTAINER", "LargePdfContainer"],
  ["LARGE_OFFICE_CONTAINER", "LargeOfficeContainer"],
  ["LARGE_IMAGE_CONTAINER", "LargeImageContainer"],
];
const before = () => ({
  id: oldId,
  version: {
    resources: {
      bindings: [
        { name: "ASSETS", type: "assets" },
        { name: "DB", type: "d1", id: "db", database_id: "db" },
        {
          name: "MATERIAL_ORIGINALS",
          type: "r2_bucket",
          bucket_name: "originals",
        },
        { name: "MATERIAL_CLEAN", type: "r2_bucket", bucket_name: "clean" },
        { name: "SECRET", type: "secret_text" },
        ...Object.entries(releaseVariables).map(([name, text]) => ({
          name,
          type: "plain_text",
          text,
        })),
      ],
      script_runtime: {
        assets: { run_worker_first: true, retained: "synthetic" },
      },
    },
  },
});
const candidate = (base) => ({
  resources: {
    script_runtime: structuredClone(base.version.resources.script_runtime),
    bindings: [
      ...base.version.resources.bindings,
      ...names.map(([name, class_name], i) => ({
        name,
        type: "durable_object_namespace",
        class_name,
        namespace_id: String(i + 1).repeat(32),
      })),
    ],
  },
});
async function artifact(base) {
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      keep_assets: true,
      assets: { config: { run_worker_first: true } },
      bindings: bindingDeclarations(base.version.resources.bindings, {
        preserveMaintenance: true,
      }),
      keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
      annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    }),
  );
  const encoded = new Response(form),
    retained = {
      bytes: new Uint8Array(await encoded.arrayBuffer()),
      contentType: encoded.headers.get("Content-Type"),
    };
  return serializeLargeWorkerCandidate({
    retained,
    active: base,
    latestVersionId: oldId,
    observedMigrationTag: "v1",
  });
}
async function fixture(maintenance) {
  const base = before();
  if (maintenance !== undefined)
    base.version.resources.bindings.find(
      (row) => row.name === "STAGE2_MAINTENANCE_ENABLED",
    ).text = maintenance;
  const prepared = await artifact(base),
    states = [],
    calls = [];
  const opts = {
    sha,
    readState: async () => ({
      active: structuredClone(base),
      latestVersionId: oldId,
      migrationTag: "v1",
    }),
    assertLease: async () => {},
    verifySource: async (value) => assert.equal(value, sha),
    checkpoint: async (record) => states.push(record),
    serialize: async () => prepared,
    postCandidate: async (input) => {
      calls.push(input);
      return { id: newId };
    },
    readCandidate: async () => candidate(base),
  };
  return { base, states, calls, opts };
}
test("coordinator checks baseline and records upload before verifying closed bindings", async () => {
  const f = await fixture(),
    result = await coordinateLargeWorkerCandidate(f.opts);
  assert.deepEqual(
    f.states.map((row) => row.phase),
    ["upload-starting", "uploaded", "candidate-bindings-verified"],
  );
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].strictInheritance, true);
  assert.deepEqual(result, {
    candidateVersionId: newId,
    featureEnabled: false,
    containerHealthVerified: false,
    trafficSelected: false,
  });
});
test("changed baseline stops before write; uncertain upload is never retried", async () => {
  const f = await fixture();
  let reads = 0;
  f.opts.readState = async () => ({
    active: structuredClone(f.base),
    latestVersionId: oldId,
    migrationTag: ++reads === 1 ? "v1" : "v2",
  });
  await assert.rejects(
    coordinateLargeWorkerCandidate(f.opts),
    /baseline changed/,
  );
  assert.equal(f.calls.length, 0);
  const g = await fixture();
  g.opts.postCandidate = async () => {
    g.calls.push(1);
    throw Error("unknown result");
  };
  await assert.rejects(coordinateLargeWorkerCandidate(g.opts));
  assert.equal(g.calls.length, 1);
  assert.deepEqual(
    g.states.map((row) => row.phase),
    ["upload-starting"],
  );
});
test("a candidate with changed retained assets is not verified for traffic", async () => {
  const f = await fixture();
  f.opts.readCandidate = async () => {
    const value = candidate(f.base);
    value.resources.script_runtime.assets.retained = "changed";
    return value;
  };
  await assert.rejects(
    coordinateLargeWorkerCandidate(f.opts),
    /did not read back/,
  );
  assert.deepEqual(
    f.states.map((row) => row.phase),
    ["upload-starting", "uploaded"],
  );
  assert.equal(f.calls.length, 1);
});
test("fixed container requests use private namespaces, pinned images, and zero initial instances", async () => {
  const version = candidate(before()),
    images = Object.fromEntries(
      ["pdf", "office", "image"].map((kind) => [
        kind,
        `registry.cloudflare.com/${accountId}/unnc-${kind}@sha256:${"a".repeat(64)}`,
      ]),
    );
  const specs = prepareContainerApplicationRequests({ version, images });
  assert.equal(specs.length, 3);
  for (const item of specs) {
    assert.equal(item.request.instances, 0);
    assert.equal(item.request.max_instances, 1);
    assert.equal(item.request.configuration.instance_type, "basic");
  }
  assert.throws(() =>
    prepareContainerApplicationRequests({
      version,
      images: { ...images, pdf: "external.example/unsafe:latest" },
    }),
  );
  const probes = [];
  assert.deepEqual(
    await verifyPrivateContainerReadiness({
      probe: async (binding) => {
        probes.push(binding);
        return new Response("ready");
      },
    }),
    {
      allPrivateContainersReady: true,
      uploadEnabled: false,
      fullUploadVerified: false,
    },
  );
  assert.deepEqual(
    probes,
    names.map(([binding]) => binding),
  );
  await assert.rejects(
    verifyPrivateContainerReadiness({
      probe: async () => new Response("unavailable", { status: 503 }),
    }),
  );
  await assert.rejects(
    verifyPrivateContainerReadiness({
      probe: async (_binding, { signal }) => {
        assert.equal(signal.aborted, false);
        return new Response("ready-but-unexpected");
      },
    }),
  );
});

test("closed candidate retains an enabled maintenance binding and refuses changed readback", async () => {
  const f = await fixture("true");
  assert.equal(
    (await coordinateLargeWorkerCandidate(f.opts)).trafficSelected,
    false,
  );
  const g = await fixture("true");
  g.opts.readCandidate = async () => {
    const value = candidate(g.base);
    value.resources.bindings.find(
      (row) => row.name === "STAGE2_MAINTENANCE_ENABLED",
    ).text = "false";
    return value;
  };
  await assert.rejects(coordinateLargeWorkerCandidate(g.opts), /maintenance/);
});

test("a definite provider rejection is journaled without retry, while uncertain failure remains unknown", async () => {
  const { ReleaseOperationError } =
    await import("../scripts/release-backup.mjs");
  const f = await fixture();
  const error = Object.assign(
    new ReleaseOperationError("synthetic rejection"),
    { httpStatus: 422, serviceCodes: [10211] },
  );
  f.opts.postCandidate = async () => {
    f.calls.push(1);
    throw error;
  };
  await assert.rejects(coordinateLargeWorkerCandidate(f.opts));
  assert.equal(f.calls.length, 1);
  assert.deepEqual(
    f.states.map((row) => row.phase),
    ["upload-starting", "upload-rejected"],
  );
  assert.equal(f.states.at(-1).httpStatus, 422);
  assert.deepEqual(f.states.at(-1).serviceCodes, [10211]);
  const g = await fixture();
  g.opts.postCandidate = async () => {
    g.calls.push(1);
    throw Error("network uncertain");
  };
  await assert.rejects(coordinateLargeWorkerCandidate(g.opts));
  assert.equal(g.calls.length, 1);
  assert.deepEqual(
    g.states.map((row) => row.phase),
    ["upload-starting"],
  );
});
