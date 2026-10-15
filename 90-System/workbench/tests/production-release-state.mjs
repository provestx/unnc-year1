import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  readProductionReleaseState,
  assertSameRetainedState,
  assertStagedRetainedState,
  assertRetainedRollback,
} from "../scripts/production-release-state.mjs";

const account = "b47e61f0f5f8d4c78c85f941a07ffa50";
const root = `https://api.cloudflare.com/client/v4/accounts/${account}`;
const worker = "/workers/scripts/unncstudy-workbench";
const database = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const oldId = "41ced885-a7c4-420a-a456-cc43841b9644";
const candidateId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const oldCommit = "98d3f5f926e73a2466c0039d13b848994fd97583";
const candidateCommit = "ab".repeat(20);
const token = "synthetic-token-never-log";
const privateUrl = "https://private.invalid/private-study-material.pdf";
const sensitive = "synthetic-private-response-never-log";
const sql = "SELECT payload FROM workbench_snapshot WHERE id='personal'";
const publicUrl = "https://unncstudy.online/api/public/app-version";
const newBuild = { version: "v0.5.12", commit: candidateCommit };
const oldBuild = { version: "v0.5.11", commit: oldCommit };

function fixture() {
  const bindings = [
    { name: "DB", type: "d1", id: database },
    { name: "ASSETS", type: "assets" },
    { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
    {
      name: "REGISTRATION_PASSWORD_HASH",
      type: "secret_text",
      text: sensitive,
    },
    { name: "LOGIN_PASSWORD_HASH", type: "secret_text", value: sensitive },
    { name: "SESSION_SECRET", type: "secret_text", value: sensitive },
    { name: "PREVIEW_PASSWORD_HASH", type: "secret_text", text: sensitive },
    { name: "GRADER_API_KEY", type: "secret_text", value: sensitive },
    { name: "IMPORT_ROUTINE_TOKEN", type: "secret_text", value: sensitive },
    { name: "PRIVATE_ORIGIN", type: "plain_text", text: privateUrl },
    {
      name: "SCHEDULE",
      type: "service",
      service: "existing-routine",
      environment: "production",
      entrypoint: "RoutineFire",
    },
    {
      name: "RUNTIME",
      type: "durable_object_namespace",
      namespace_id: "cc".repeat(16),
      class_name: "ExistingRuntime",
      script_name: "unncstudy-workbench",
      environment: "production",
    },
  ];
  const payload = JSON.stringify({
    fileAssets: { one: privateUrl, two: sensitive },
    previewAssets: { example: privateUrl },
    privateAnswer: sensitive,
  });
  const remote = {
    deployments: {
      deployments: [
        {
          id: "deployment-metadata",
          versions: [{ version_id: oldId, percentage: 100 }],
        },
      ],
    },
    versions: { items: [{ id: oldId }] },
    details: { [oldId]: { id: oldId, resources: { bindings } } },
    settings: { bindings: structuredClone(bindings), assets: undefined },
    snapshot: [{ success: true, results: [{ payload }] }],
    publicData: {
      version: "v0.5.11",
      commit: oldCommit,
      ignoredPrivateData: sensitive,
    },
  };
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, ...init });
    let result;
    if (url === root + worker + "/deployments") result = remote.deployments;
    else if (url === root + worker + "/versions") result = remote.versions;
    else if (url === root + worker + "/settings") result = remote.settings;
    else if (url === root + `/d1/database/${database}/query`)
      result = remote.snapshot;
    else if (url.startsWith(root + worker + "/versions/"))
      result = remote.details[url.slice((root + worker + "/versions/").length)];
    else if (url === "https://unncstudy.online/api/public/app-version")
      return { ok: true, json: async () => remote.publicData };
    else assert.fail("unexpected endpoint");
    return { ok: true, json: async () => ({ success: true, result }) };
  };
  return {
    remote,
    calls,
    fetcher,
    payload,
    env: { CLOUDFLARE_API_TOKEN: token },
  };
}

const read = (f, extra = {}) =>
  readProductionReleaseState({ env: f.env, fetcher: f.fetcher, ...extra });

function stage(f) {
  f.remote.versions.items[0].id = candidateId;
  f.remote.details[candidateId] = structuredClone(f.remote.details[oldId]);
  f.remote.details[candidateId].id = candidateId;
  f.remote.details[candidateId].annotations = {
    "workers/tag": newBuild.version,
    "workers/message":
      "Approved code-only " + newBuild.version + " " + candidateCommit,
  };
}

test("candidate detail projection returns only validated source annotations, never arbitrary fields", async () => {
  const f = fixture();
  stage(f);
  f.remote.details[candidateId].annotations.private = sensitive;
  const staged = await read(f, { candidateVersionId: candidateId });
  assert.deepEqual(staged.candidateBuild, {
    versionId: candidateId,
    tag: newBuild.version,
    message: "Approved code-only " + newBuild.version + " " + candidateCommit,
  });
  assert.ok(!JSON.stringify(staged).includes(sensitive));
  f.remote.details[candidateId].annotations["workers/message"] = sensitive;
  const invalid = await read(f, { candidateVersionId: candidateId });
  assert.equal(invalid.candidateBuild, null);
  assert.ok(!JSON.stringify(invalid).includes(sensitive));
});

function deploy(f) {
  stage(f);
  f.remote.deployments.deployments[0].versions[0].version_id = candidateId;
  f.remote.publicData = { version: "v0.5.12", commit: candidateCommit };
}

function assertSanitized(error) {
  assert.equal(error instanceof Error, true);
  assert.match(error.message, /^Production state check stopped:/);
  for (const raw of [token, sensitive, privateUrl]) {
    assert.equal(error.message.includes(raw), false);
    assert.equal(error.stack.includes(raw), false);
  }
  assert.equal(error.cause, undefined);
  return true;
}

test("production read uses fixed endpoints and only GET or the exact snapshot SELECT", async () => {
  const f = fixture();
  const reads = [];
  f.env = new Proxy(f.env, {
    get(target, key) {
      reads.push(key);
      return target[key];
    },
  });
  const result = await read(f);
  assert.deepEqual(reads, ["CLOUDFLARE_API_TOKEN"]);
  assert.equal(result.activeVersionId, oldId);
  assert.equal(result.latestVersionId, oldId);
  assert.equal(result.publicVersion, "v0.5.11");
  assert.equal(result.publicCommit, oldCommit);
  assert.equal(
    result.snapshotSha256,
    createHash("sha256").update(f.payload).digest("hex"),
  );
  assert.equal(result.fileAssetsCount, 2);
  assert.equal(result.previewAssetsCount, 1);
  assert.equal(result.assetsRoutingMetadataAvailable, false);
  assert.equal(f.calls.length, 6);
  for (const call of f.calls) {
    assert.equal(call.redirect, "error");
    assert.ok(call.signal instanceof AbortSignal);
    if (call.method === "POST") {
      assert.equal(call.url, root + `/d1/database/${database}/query`);
      assert.deepEqual(JSON.parse(call.body), { sql, params: [] });
    } else {
      assert.equal(call.method, "GET");
      assert.equal(call.body, undefined);
    }
    if (call.url.startsWith(root + "/"))
      assert.equal(call.headers.Authorization, "Bearer " + token);
    else assert.equal(call.headers.Authorization, undefined);
  }
  const logged = JSON.stringify(result);
  for (const raw of [
    token,
    sensitive,
    privateUrl,
    "privateAnswer",
    "ignoredPrivateData",
  ])
    assert.equal(logged.includes(raw), false);
  assert.deepEqual(
    result.bindings.find((b) => b.name === "SESSION_SECRET"),
    { name: "SESSION_SECRET", type: "secret_text" },
  );
  assert.equal(
    result.bindings.find((b) => b.name === "DB").database_id,
    database,
  );
  assert.equal(
    result.bindings.find((b) => b.name === "SCHEDULE").service,
    "existing-routine",
  );
});

test("secret descriptors never access secret value or text fields", async () => {
  const f = fixture();
  for (const bindings of [
    f.remote.details[oldId].resources.bindings,
    f.remote.settings.bindings,
  ])
    for (const binding of bindings.filter((b) => b.type === "secret_text"))
      for (const field of ["value", "text"])
        Object.defineProperty(binding, field, {
          get() {
            assert.fail("read a secret value");
          },
        });
  await read(f);
});

test("D1 old id and new database_id descriptors normalize consistently", async () => {
  const f = fixture();
  const db = f.remote.settings.bindings.find((b) => b.name === "DB");
  db.database_id = db.id;
  delete db.id;
  const result = await read(f);
  assert.deepEqual(result.bindings, result.settingsBindings);
});

test("only a valid explicit candidate allows latest to differ from the active version", async () => {
  const f = fixture();
  const before = await read(f);
  stage(f);
  await assert.rejects(read(f), /latest Worker version/);
  const staged = await read(f, { candidateVersionId: candidateId });
  assert.equal(staged.activeVersionId, oldId);
  assert.equal(staged.latestVersionId, candidateId);
  assert.equal(
    assertStagedRetainedState(before, staged, {
      candidateVersionId: candidateId,
    }),
    true,
  );
});

test("exact released commit and version may change while retained state stays equal", async () => {
  const f = fixture();
  const before = await read(f);
  deploy(f);
  const after = await read(f);
  after.etag = "new-safe-etag";
  assert.equal(
    assertSameRetainedState(before, after, {
      candidateCommit,
      candidateVersion: "v0.5.12",
    }),
    true,
  );
});

for (const [label, corrupt, expected] of [
  [
    "gradual deployment",
    (f) =>
      f.remote.deployments.deployments[0].versions.push({
        version_id: candidateId,
        percentage: 1,
      }),
    /single 100 percent/,
  ],
  [
    "partial deployment",
    (f) => (f.remote.deployments.deployments[0].versions[0].percentage = 99),
    /single 100 percent/,
  ],
  [
    "missing deployment",
    (f) => (f.remote.deployments.deployments = []),
    /single 100 percent/,
  ],
  [
    "stale latest",
    (f) => (f.remote.versions.items[0].id = candidateId),
    /latest Worker version/,
  ],
  [
    "missing latest",
    (f) => (f.remote.versions.items = []),
    /latest Worker version/,
  ],
  [
    "wrong version details",
    (f) => (f.remote.details[oldId].id = candidateId),
    /details do not match/,
  ],
  [
    "missing ASSETS",
    (f) =>
      (f.remote.details[oldId].resources.bindings = f.remote.details[
        oldId
      ].resources.bindings.filter((b) => b.name !== "ASSETS")),
    /ASSETS binding/,
  ],
  [
    "changed DB",
    (f) => (f.remote.details[oldId].resources.bindings[0].id = candidateId),
    /DB binding/,
  ],
  [
    "conflicting D1 aliases",
    (f) =>
      (f.remote.details[oldId].resources.bindings[0].database_id = candidateId),
    /D1 resource/,
  ],
  [
    "missing auth secret",
    (f) =>
      (f.remote.details[oldId].resources.bindings = f.remote.details[
        oldId
      ].resources.bindings.filter((b) => b.name !== "SESSION_SECRET")),
    /authentication secret/,
  ],
  [
    "disabled account authentication",
    (f) => (f.remote.details[oldId].resources.bindings[2].text = "false"),
    /authentication is not enabled/,
  ],
  [
    "wrong secret type",
    (f) =>
      (f.remote.details[oldId].resources.bindings.find(
        (b) => b.name === "LOGIN_PASSWORD_HASH",
      ).type = "plain_text"),
    /authentication secret/,
  ],
  [
    "duplicate binding",
    (f) =>
      f.remote.details[oldId].resources.bindings.push({
        name: "ASSETS",
        type: "assets",
      }),
    /duplicate/,
  ],
  [
    "settings missing assets",
    (f) =>
      (f.remote.settings.bindings = f.remote.settings.bindings.filter(
        (b) => b.name !== "ASSETS",
      )),
    /ASSETS binding/,
  ],
  [
    "different settings",
    (f) =>
      (f.remote.settings.bindings.find(
        (b) => b.name === "PRIVATE_ORIGIN",
      ).text = "https://changed.invalid"),
    /settings bindings/,
  ],
  [
    "unsafe resource URL",
    (f) =>
      (f.remote.details[oldId].resources.bindings.find(
        (b) => b.name === "SCHEDULE",
      ).service = privateUrl),
    /resource identifier/,
  ],
  [
    "snapshot failure",
    (f) => (f.remote.snapshot[0].success = false),
    /exactly one payload/,
  ],
  [
    "missing snapshot",
    (f) => (f.remote.snapshot[0].results = []),
    /exactly one payload/,
  ],
  [
    "multiple snapshots",
    (f) => f.remote.snapshot[0].results.push({ payload: f.payload }),
    /exactly one payload/,
  ],
  [
    "invalid payload JSON",
    (f) => (f.remote.snapshot[0].results[0].payload = sensitive),
    /payload is invalid JSON/,
  ],
  [
    "missing asset manifest",
    (f) =>
      (f.remote.snapshot[0].results[0].payload = JSON.stringify({
        fileAssets: [],
      })),
    /asset manifests/,
  ],
  [
    "invalid public version",
    (f) => (f.remote.publicData.version = sensitive),
    /metadata is invalid/,
  ],
  [
    "short public commit",
    (f) => (f.remote.publicData.commit = oldCommit.slice(0, 7)),
    /metadata is invalid/,
  ],
])
  test("refuses " + label + " without exposing private data", async () => {
    const f = fixture();
    corrupt(f);
    await assert.rejects(read(f), (error) => {
      assert.match(error.message, expected);
      return assertSanitized(error);
    });
  });

test("missing token and injected candidate URL stop before any network request", async () => {
  const f = fixture();
  f.env = {};
  await assert.rejects(read(f), /existing Cloudflare token/);
  await assert.rejects(
    read(f, { candidateVersionId: privateUrl }),
    assertSanitized,
  );
  assert.equal(f.calls.length, 0);
});

for (const [label, fetcher] of [
  [
    "network failure",
    async () => {
      throw new Error(token + sensitive + privateUrl);
    },
  ],
  [
    "HTTP failure",
    async () => ({
      ok: false,
      status: 403,
      json: async () => {
        throw new Error(sensitive);
      },
    }),
  ],
  [
    "invalid JSON",
    async () => ({
      ok: true,
      json: async () => {
        throw new Error(token + sensitive);
      },
    }),
  ],
  [
    "API error body",
    async () => ({
      ok: true,
      json: async () => ({
        success: false,
        errors: [{ message: token + sensitive }],
      }),
    }),
  ],
])
  test("sanitizes " + label, async () => {
    await assert.rejects(
      readProductionReleaseState({
        env: { CLOUDFLARE_API_TOKEN: token },
        fetcher,
      }),
      assertSanitized,
    );
  });

test("staged validation refuses changed production, candidate bindings, snapshot and public build", async () => {
  const f = fixture();
  const before = await read(f);
  stage(f);
  const staged = await read(f, { candidateVersionId: candidateId });
  for (const corrupt of [
    (s) => (s.activeVersionId = candidateId),
    (s) => (s.latestVersionId = oldId),
    (s) => s.candidateBindings.pop(),
    (s) => (s.snapshotSha256 = "ff".repeat(32)),
    (s) => s.fileAssetsCount++,
    (s) => s.previewAssetsCount++,
    (s) => (s.publicCommit = candidateCommit),
    (s) => (s.publicVersion = "v0.5.12"),
    (s) => s.bindings.pop(),
  ]) {
    const changed = structuredClone(staged);
    corrupt(changed);
    assert.throws(
      () =>
        assertStagedRetainedState(before, changed, {
          candidateVersionId: candidateId,
        }),
      assertSanitized,
    );
  }
  assert.throws(
    () =>
      assertStagedRetainedState(before, staged, { candidateVersionId: oldId }),
    assertSanitized,
  );
});

test("final validation refuses incomplete metadata, changed state, stale build and inexact candidate", async () => {
  const f = fixture();
  const before = await read(f);
  deploy(f);
  const after = await read(f);
  for (const corrupt of [
    (s) => (s.latestVersionId = oldId),
    (s) => (s.databaseId = candidateId),
    (s) => (s.snapshotSha256 = "ff".repeat(32)),
    (s) => s.fileAssetsCount++,
    (s) => s.previewAssetsCount++,
    (s) => (s.publicCommit = oldCommit),
    (s) => (s.publicVersion = "v0.5.11"),
    (s) =>
      (s.bindings.find((b) => b.name === "PRIVATE_ORIGIN").fingerprint =
        "aa".repeat(32)),
    (s) => s.settingsBindings.pop(),
    (s) => (s.bindings = s.settingsBindings = []),
    (s) => s.bindings.push(null),
  ]) {
    const changed = structuredClone(after);
    corrupt(changed);
    assert.throws(
      () =>
        assertSameRetainedState(before, changed, {
          candidateCommit,
          candidateVersion: "v0.5.12",
        }),
      assertSanitized,
    );
  }
  assert.throws(
    () =>
      assertSameRetainedState(before, after, {
        candidateCommit: candidateCommit.slice(0, 7),
        candidateVersion: "v0.5.12",
      }),
    assertSanitized,
  );
  assert.throws(
    () =>
      assertSameRetainedState(before, after, {
        candidateCommit,
        candidateVersion: "v0.5.11",
      }),
    assertSanitized,
  );
});

function convergingFixture(sequence, { rollback = false } = {}) {
  const f = fixture();
  if (rollback) stage(f);
  else deploy(f);
  const fetcher = f.fetcher;
  const sleeps = [],
    logs = [];
  let clock = 0,
    publicCalls = 0;
  f.fetcher = async (url, init) => {
    if (url !== publicUrl) return fetcher(url, init);
    f.calls.push({ url, ...init });
    const sample = sequence[Math.min(publicCalls++, sequence.length - 1)];
    clock += 1000;
    if (sample instanceof Error) throw sample;
    return new Response(
      JSON.stringify(
        Object.hasOwn(sample, "metadata") ? sample.metadata : sample,
      ),
      {
        status: sample.status ?? 200,
        headers: {
          "X-Workbench-Version": sample.headerVersion ?? sample.version,
          "X-Workbench-Commit": sample.headerCommit ?? sample.commit,
        },
      },
    );
  };
  const options = {
    ...(rollback ? { candidateVersionId: candidateId } : {}),
    expectedPublicBuild: rollback ? oldBuild : newBuild,
    publicTimeoutMs: 10000,
    publicRetryIntervalMs: 2000,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    log: (message) => logs.push(message),
  };
  return {
    f,
    options,
    sleeps,
    logs,
    publicCalls: () => publicCalls,
    clock: () => clock,
  };
}

test("post-cut state retries only public old builds and transient network errors; CF and D1 are read once", async () => {
  const transient = new Error(sensitive);
  transient.cause = { code: "ECONNRESET" };
  const c = convergingFixture([oldBuild, transient, newBuild]);
  const result = await read(c.f, c.options);
  assert.equal(result.publicVersion, newBuild.version);
  assert.equal(result.publicCommit, newBuild.commit);
  assert.equal(c.publicCalls(), 3);
  assert.deepEqual(c.sleeps, [2000, 2000]);
  const apiCalls = c.f.calls.filter((call) => call.url !== publicUrl);
  assert.equal(apiCalls.length, 5);
  assert.equal(new Set(apiCalls.map((call) => call.url)).size, 5);
  for (const call of c.f.calls.filter((call) => call.url === publicUrl)) {
    assert.equal(call.method, "GET");
    assert.equal(call.credentials, "omit");
    assert.equal(call.cache, "no-store");
    assert.equal(call.body, undefined);
    assert.equal(call.headers.Authorization, undefined);
  }
  assert.ok(
    c.logs.every(
      (message) =>
        ![token, sensitive, privateUrl].some((raw) => message.includes(raw)),
    ),
  );
});

test("rollback public read converges to the fixed baseline while latest remains the failed candidate", async () => {
  const baseline = fixture();
  const before = await read(baseline);
  const c = convergingFixture([newBuild, oldBuild], { rollback: true });
  const after = await read(c.f, c.options);
  assert.equal(c.publicCalls(), 2);
  assertStagedRetainedState(before, after, { candidateVersionId: candidateId });
  assertRetainedRollback(before, after, { candidateVersionId: candidateId });
  for (const mutate of [
    (state) => {
      state.activeVersionId = candidateId;
    },
    (state) => {
      state.latestVersionId = oldId;
    },
    (state) => {
      state.snapshotSha256 = "f".repeat(64);
    },
    (state) => {
      state.bindings = state.bindings.slice(1);
    },
    (state) => {
      state.publicCommit = candidateCommit;
    },
  ]) {
    const changed = structuredClone(after);
    mutate(changed);
    assert.throws(
      () =>
        assertRetainedRollback(before, changed, {
          candidateVersionId: candidateId,
        }),
      /Production state check stopped/,
    );
  }
});

test("persistent mixed public metadata and headers exhaust a finite deadline without CF or D1 rereads", async () => {
  const c = convergingFixture([{ ...newBuild, headerCommit: oldCommit }]);
  await assert.rejects(
    read(c.f, c.options),
    /did not converge before the deadline/,
  );
  assert.equal(c.clock(), 10000);
  assert.equal(c.publicCalls(), 4);
  assert.equal(c.f.calls.filter((call) => call.url !== publicUrl).length, 5);
});

for (const [label, sample] of [
  ["HTTP failure", { ...oldBuild, status: 503 }],
  [
    "invalid metadata",
    { ...oldBuild, metadata: { version: sensitive, commit: oldCommit } },
  ],
  ["null metadata", { ...oldBuild, metadata: null }],
  ["invalid headers", { ...oldBuild, headerCommit: oldCommit.slice(0, 7) }],
  ["unclassified network error", new Error(sensitive)],
])
  test(`expected public build ${label} stops immediately without retries`, async () => {
    const c = convergingFixture([sample, newBuild]);
    await assert.rejects(read(c.f, c.options), assertSanitized);
    assert.equal(c.publicCalls(), 1);
    assert.deepEqual(c.sleeps, []);
  });

for (const [label, corrupt] of [
  [
    "D1 failure",
    (f) => {
      f.remote.snapshot[0].success = false;
    },
  ],
  [
    "binding failure",
    (f) => {
      f.remote.details[candidateId].resources.bindings.pop();
    },
  ],
  [
    "CF deployment failure",
    (f) => {
      f.remote.deployments.deployments[0].versions[0].percentage = 99;
    },
  ],
])
  test(`expected build cannot retry or postpone ${label}`, async () => {
    const c = convergingFixture([oldBuild, newBuild]);
    corrupt(c.f);
    await assert.rejects(read(c.f, c.options), assertSanitized);
    assert.equal(c.publicCalls(), 0);
    assert.deepEqual(c.sleeps, []);
    const urls = c.f.calls.map((call) => call.url);
    assert.equal(new Set(urls).size, urls.length);
  });

test("a transient CF API failure is never retried even when a public build is expected", async () => {
  const c = convergingFixture([newBuild]);
  const fetcher = c.f.fetcher;
  c.f.fetcher = async (url, init) => {
    if (url.endsWith("/deployments")) {
      c.f.calls.push({ url, ...init });
      const error = new Error(sensitive);
      error.code = "ECONNRESET";
      throw error;
    }
    return fetcher(url, init);
  };
  await assert.rejects(read(c.f, c.options), assertSanitized);
  assert.equal(c.publicCalls(), 0);
  assert.equal(
    c.f.calls.filter((call) => call.url.endsWith("/deployments")).length,
    1,
  );
  assert.deepEqual(c.sleeps, []);
});

test("expected public build is captured before asynchronous reads and cannot change during retry", async () => {
  const c = convergingFixture([oldBuild]);
  const expected = { ...newBuild };
  c.options.expectedPublicBuild = expected;
  let time = 0;
  c.options.now = () => time;
  c.options.sleep = async (ms) => {
    time += ms;
    expected.version = oldBuild.version;
    expected.commit = oldBuild.commit;
  };
  await assert.rejects(
    read(c.f, c.options),
    /did not converge before the deadline/,
  );
  assert.equal(time, 10000);
});

test("native abort bounds a stalled public body and allows one later successful read", async (t) => {
  const f = fixture();
  deploy(f);
  const fetcher = f.fetcher;
  const keepAlive = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(keepAlive));
  let calls = 0;
  f.fetcher = async (url, init) => {
    if (url !== publicUrl) return fetcher(url, init);
    calls++;
    const response = new Response(JSON.stringify(newBuild), {
      headers: {
        "X-Workbench-Version": newBuild.version,
        "X-Workbench-Commit": newBuild.commit,
      },
    });
    if (calls === 1) response.json = () => new Promise(() => {});
    return response;
  };
  const result = await read(f, {
    expectedPublicBuild: newBuild,
    publicTimeoutMs: 200,
    publicRequestTimeoutMs: 10,
    publicRetryIntervalMs: 1,
    log: () => {},
  });
  assert.equal(result.publicCommit, candidateCommit);
  assert.equal(calls, 2);
});

test("native public total deadline aborts a stalled fetch even if the transport ignores its signal", async (t) => {
  const f = fixture();
  deploy(f);
  const fetcher = f.fetcher;
  const keepAlive = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(keepAlive));
  let calls = 0;
  f.fetcher = async (url, init) => {
    if (url !== publicUrl) return fetcher(url, init);
    calls++;
    return new Promise(() => {});
  };
  await assert.rejects(
    read(f, {
      expectedPublicBuild: newBuild,
      publicTimeoutMs: 15,
      publicRequestTimeoutMs: 200,
      publicRetryIntervalMs: 1,
      // The deadline's abort is authoritative even if the clock observation
      // still shows a fractional scheduling window before that deadline.
      now: () => 0,
      log: () => {},
    }),
    /did not converge before the deadline/,
  );
  assert.equal(calls, 1);
});

test("invalid expected public builds or deadlines stop before credentials and requests", async () => {
  for (const options of [
    { expectedPublicBuild: { ...newBuild, commit: oldCommit.slice(0, 7) } },
    { expectedPublicBuild: { ...newBuild, version: sensitive } },
    { expectedPublicBuild: newBuild, publicTimeoutMs: 0 },
    { expectedPublicBuild: newBuild, publicRetryIntervalMs: Infinity },
  ]) {
    const f = fixture();
    f.env = new Proxy(
      {},
      {
        get() {
          assert.fail("invalid parameters read credentials");
        },
      },
    );
    await assert.rejects(read(f, options), assertSanitized);
    assert.deepEqual(f.calls, []);
  }
});
