import test from "node:test";
import assert from "node:assert/strict";
import { runLargeHealthRelease } from "../scripts/run-large-health-release.mjs";

const sha = "a".repeat(40);
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: sha,
};
const names = [
  ["PDF", "Pdf"],
  ["OFFICE", "Office"],
  ["IMAGE", "Image"],
];
const version = () => ({
  annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
  resources: {
    bindings: names.map(([name, type], index) => ({
      name: `LARGE_${name}_CONTAINER`,
      type: "durable_object_namespace",
      class_name: `Large${type}Container`,
      namespace_id: String(index),
    })),
  },
});
const result = {
  allPrivateContainersReady: true,
  uploadEnabled: false,
  fullUploadVerified: false,
};
function fixture({ changed = false, enabled = false, held = true } = {}) {
  const calls = [],
    v = version();
  if (enabled)
    v.resources.bindings.push({
      name: "LARGE_UPLOADS_ENABLED",
      type: "plain_text",
      text: "true",
    });
  let reads = 0;
  return {
    calls,
    options: {
      env,
      query: async () => ({ results: [] }),
      lock: async (action) => {
        calls.push(action);
        return { held };
      },
      active: async () => ({
        id: changed && reads++ ? "changed" : "initial",
        version: v,
      }),
      reconcile: async () => {},
      probe: async () => {
        calls.push("probe");
        return result;
      },
    },
  };
}
test("health uses the deployment lease around a closed active version", async () => {
  const f = fixture();
  assert.deepEqual(await runLargeHealthRelease(f.options), {
    allPrivateContainersReady: true,
    featureEnabled: false,
    fullUploadVerified: false,
  });
  assert.deepEqual(f.calls, [
    "acquire",
    "assert",
    "probe",
    "assert",
    "release",
  ]);
});
test("health keeps the recovered worker source when reconciling", async () => {
  const f = fixture(),
    old = "b".repeat(40),
    v = version();
  v.annotations["workers/message"] = `UNNC Study 1.1 ${old}`;
  f.options.query = async () => ({
    results: [
      {
        payload: JSON.stringify({
          sourceSha: old,
          candidateVersionId: "initial",
        }),
      },
    ],
  });
  f.options.closedSource = (record, current) => {
    assert.equal(current, sha);
    return record.sourceSha;
  };
  f.options.active = async () => ({ id: "initial", version: v });
  let seen;
  f.options.reconcile = async (arg) => {
    seen = arg.sha;
  };
  await runLargeHealthRelease(f.options);
  assert.equal(seen, old);
});

test("enabled flags and concurrent version changes fail closed", async () => {
  const f = fixture({ enabled: true });
  await assert.rejects(runLargeHealthRelease(f.options));
  assert.deepEqual(f.calls, ["acquire", "release"]);
  const g = fixture({ changed: true });
  await assert.rejects(runLargeHealthRelease(g.options), /changed/);
  assert.deepEqual(g.calls, [
    "acquire",
    "assert",
    "probe",
    "assert",
    "release",
  ]);
});
test("non-dispatch and a held lease do not start a probe", async () => {
  const f = fixture();
  await assert.rejects(runLargeHealthRelease({ ...f.options, env: {} }));
  assert.deepEqual(f.calls, []);
  const g = fixture({ held: false });
  await assert.rejects(runLargeHealthRelease(g.options));
  assert.deepEqual(g.calls, ["acquire"]);
});

test("health uses the shared dispatch workflow without changing normal deployment", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(
    new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
    "utf8",
  );
  assert.match(source, /group: publish-site/);
  assert.match(source, /inputs\.release_kind == 'code'/);
  assert.match(source, /inputs\.release_kind == 'large-health'/);
  assert.match(source, /node scripts\/run-large-health-release\.mjs/);
});
