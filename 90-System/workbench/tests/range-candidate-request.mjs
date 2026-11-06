import test from "node:test";
import assert from "node:assert/strict";
import {
  createRangeCandidateRequest,
  createStagedWriteRouteAssertion,
  createLiveWriteRouteAssertion,
} from "../scripts/range-candidate-request.mjs";
const sha = "a".repeat(40),
  id = "11111111-1111-4111-8111-111111111111";
const headers = { "X-Workbench-Worker-Version": id, "X-Workbench-Commit": sha };
const prefix = `/__range_candidate/v1/${id}/${sha}`;
const activeIdForTest = "22222222-2222-4222-8222-222222222222";
test("live routing proof binds the whole enabled version and lease", async () => {
  const names = [
    "LARGE_UPLOADS_ENABLED",
    "LARGE_OFFICE_UPLOADS_ENABLED",
    "LARGE_IMAGE_UPLOADS_ENABLED",
    "LARGE_RANGE_UPLOADS_ENABLED",
  ];
  const bindings = [
    { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
    { name: "RANGE_BROWSER", type: "browser" },
    ...names.map((name) => ({ name, type: "plain_text", text: "true" })),
  ];
  const live = {
    id,
    version: {
      annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
      resources: { bindings },
    },
  };
  let leaseChecks = 0;
  const check = createLiveWriteRouteAssertion({
    sourceSha: sha,
    candidateVersionId: id,
    assertLease: async () => {
      leaseChecks++;
    },
    readActive: async () => live,
  });
  await check({ sourceSha: sha, candidateVersionId: id });
  assert.equal(leaseChecks, 2);
  await assert.rejects(
    check({ sourceSha: "b".repeat(40), candidateVersionId: id }),
  );
  live.id = activeIdForTest;
  await assert.rejects(check({ sourceSha: sha, candidateVersionId: id }));
  live.id = id;
  for (const name of names) {
    const entry = bindings.find((b) => b.name === name);
    entry.text = "false";
    await assert.rejects(check({ sourceSha: sha, candidateVersionId: id }));
    entry.text = "true";
  }
  bindings.push({ ...bindings[0] });
  await assert.rejects(check({ sourceSha: sha, candidateVersionId: id }));
});
function proof(onRead = () => {}) {
  const version = (enabled) => ({
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    resources: {
      bindings: [
        { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
        { name: "RANGE_BROWSER", type: "browser" },
        {
          name: "LARGE_RANGE_UPLOADS_ENABLED",
          type: "plain_text",
          text: enabled ? "true" : "false",
        },
      ],
    },
  });
  return createStagedWriteRouteAssertion({
    sourceSha: sha,
    activeVersionId: activeIdForTest,
    candidateVersionId: id,
    async assertLease() {},
    async readStaged() {
      onRead();
      return {
        active: { id: activeIdForTest, version: version(false) },
        candidate: { id, version: version(true) },
      };
    },
  });
}

test("every multipart request uses the version-guarded path and independently checks routing", async () => {
  const seen = [];
  let checked = 0;
  const send = createRangeCandidateRequest({
    sourceSha: sha,
    candidateVersionId: id,
    origin: "https://test.invalid",
    assertWriteRoute: proof(() => checked++),
    request: async (url, init) => {
      seen.push([
        url.pathname,
        init.headers.get("Cloudflare-Workers-Version-Overrides"),
      ]);
      return new Response(JSON.stringify({ commit: sha }), { headers });
    },
  });
  for (let part = 1; part <= 20; part++)
    await send("/api/local/v2/intake/large-part", {
      method: "POST",
      body: new Uint8Array([part]),
    });
  assert.equal(seen.length, 40);
  assert.equal(checked, 20);
  assert.ok(
    seen.every((entry) => entry[1] === 'unncstudy-workbench="' + id + '"'),
  );
  assert.equal(
    seen.filter((entry) => entry[0] === `${prefix}/api/public/app-version`)
      .length,
    20,
  );
  assert.equal(
    seen.filter(
      (entry) => entry[0] === `${prefix}/api/local/v2/intake/large-part`,
    ).length,
    20,
  );
});
test("missing or failed control-plane routing proof prevents every mutation before network dispatch", async () => {
  for (const assertWriteRoute of [
    undefined,
    async () => {},
    createStagedWriteRouteAssertion({
      sourceSha: sha,
      activeVersionId: activeIdForTest,
      candidateVersionId: id,
      async assertLease() {},
      async readStaged() {
        throw Error("staged versions changed");
      },
    }),
  ]) {
    let sends = 0;
    const request = createRangeCandidateRequest({
      sourceSha: sha,
      candidateVersionId: id,
      origin: "https://test.invalid",
      assertWriteRoute,
      async request() {
        sends++;
        throw Error("must not send");
      },
    });
    await assert.rejects(
      request("/api/local/v2/intake/large-part", { method: "POST" }),
    );
    assert.equal(sends, 0);
  }
});
test("misrouted responses and lost writes poison the client without retry", async () => {
  for (const fail of ["preflight", "mutation", "lost"]) {
    let count = 0;
    const send = createRangeCandidateRequest({
      sourceSha: sha,
      candidateVersionId: id,
      origin: "https://test.invalid",
      assertWriteRoute: proof(),
      request: async () => {
        count++;
        if (fail === "lost" && count === 2) throw Error("lost");
        return new Response(JSON.stringify({ commit: sha }), {
          headers:
            (fail === "preflight" && count === 1) ||
            (fail === "mutation" && count === 2)
              ? {
                  ...headers,
                  "X-Workbench-Worker-Version":
                    "22222222-2222-4222-8222-222222222222",
                }
              : headers,
        });
      },
    });
    await assert.rejects(
      send("/api/local/v2/intake/large-part", { method: "POST" }),
    );
    await assert.rejects(
      send("/api/local/v2/intake/large-status"),
      /reconciliation/,
    );
    assert.equal(count, fail === "preflight" ? 1 : 2);
  }
});

test("control-plane guard requires the same reviewed gateway on the exact staged pair", async () => {
  const activeId = "22222222-2222-4222-8222-222222222222";
  let leaseChecks = 0;
  const version = (enabled) => ({
    annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
    resources: {
      bindings: [
        { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
        { name: "RANGE_BROWSER", type: "browser" },
        {
          name: "LARGE_RANGE_UPLOADS_ENABLED",
          type: "plain_text",
          text: enabled ? "true" : "false",
        },
      ],
    },
  });
  const staged = {
    active: { id: activeId, version: version(false) },
    candidate: { id, version: version(true) },
  };
  const options = {
    sourceSha: sha,
    activeVersionId: activeId,
    candidateVersionId: id,
    async assertLease() {
      leaseChecks++;
    },
    async readStaged(a, b) {
      assert.equal(a, activeId);
      assert.equal(b, id);
      return staged;
    },
  };
  const check = createStagedWriteRouteAssertion(options);
  await check({ sourceSha: sha, candidateVersionId: id });
  assert.equal(leaseChecks, 2);
  const wrongSource = structuredClone(staged);
  wrongSource.active.version.annotations["workers/message"] =
    `UNNC Study 1.1 ${"b".repeat(40)}`;
  await assert.rejects(
    createStagedWriteRouteAssertion({
      ...options,
      readStaged: async () => wrongSource,
    })({ sourceSha: sha, candidateVersionId: id }),
    /gateway unconfirmed/,
  );
  const missingMetadata = structuredClone(staged);
  missingMetadata.active.version.resources.bindings.shift();
  await assert.rejects(
    createStagedWriteRouteAssertion({
      ...options,
      readStaged: async () => missingMetadata,
    })({ sourceSha: sha, candidateVersionId: id }),
    /gateway unconfirmed/,
  );
  const activeEnabled = structuredClone(staged);
  activeEnabled.active.version.resources.bindings.find(
    (b) => b.name === "LARGE_RANGE_UPLOADS_ENABLED",
  ).text = "true";
  await assert.rejects(
    createStagedWriteRouteAssertion({
      ...options,
      readStaged: async () => activeEnabled,
    })({ sourceSha: sha, candidateVersionId: id }),
    /gateway unconfirmed/,
  );
  await assert.rejects(
    check({ sourceSha: "b".repeat(40), candidateVersionId: id }),
    /identity changed/,
  );
});
