import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createProductionResourceMetadataReader,
  readProductionResourceBindingObservation,
  createProductionBucketInventoryReader,
  readAndVerifyProductionResourceBindingDelta,
} from "../scripts/production-resource-metadata-reader.mjs";
import {
  projectProductionBindingDescriptors,
  assertStagedRetainedState,
  assertSameRetainedState,
} from "../scripts/production-release-state.mjs";
import {
  proposeReviewedResourceBindingDelta,
  stage2VariableAdditions,
  registerReviewedResourceBindingDelta,
} from "../scripts/reviewed-resource-binding-delta.mjs";
import { stagedEvidenceDigest } from "../scripts/staged-build-provenance.mjs";

const accountId = "b47e61f0f5f8d4c78c85f941a07ffa50";
const workerName = "unncstudy-workbench";
const activeId = "11111111-1111-4111-a111-111111111111";
const candidateId = "22222222-2222-4222-a222-222222222222";
const bindings = [
  { name: "DB", type: "d1", id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6" },
  { name: "ASSETS", type: "assets", id: "synthetic-assets-namespace" },
  { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
  ...[
    "REGISTRATION_PASSWORD_HASH",
    "LOGIN_PASSWORD_HASH",
    "SESSION_SECRET",
  ].map((name) => ({ name, type: "secret_text" })),
];
const additions = [
  {
    name: "MATERIAL_ORIGINALS",
    type: "r2_bucket",
    bucket_name: "unncstudy-private-originals",
  },
  {
    name: "MATERIAL_CLEAN",
    type: "r2_bucket",
    bucket_name: "unncstudy-private-clean",
  },
  ...stage2VariableAdditions,
];
const root = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
const script = `/workers/scripts/${workerName}`;
const env = `/workers/services/${workerName}/environments/production`;
const sourceCommit = "ab".repeat(20);
const candidateVersion = "1.0";
function fixture(candidate = false) {
  const latestVersionId = candidate ? candidateId : activeId;
  const state = {
    accountId,
    workerName,
    activeVersionId: activeId,
    latestVersionId,
    bindings: projectProductionBindingDescriptors(bindings),
    settingsBindings: projectProductionBindingDescriptors(bindings),
    ...(candidate
      ? {
          candidateBindings: projectProductionBindingDescriptors([
            ...bindings,
            ...additions,
          ]),
        }
      : {}),
  };
  const privateText = "synthetic-private-settings-never-log";
  const rows = new Map([
    [
      script + "/versions/" + activeId,
      { id: activeId, resources: { bindings } },
    ],
    [
      script + "/versions/" + candidateId,
      { id: candidateId, resources: { bindings: [...bindings, ...additions] } },
    ],
    [
      script + "/settings",
      {
        bindings,
        compatibility_date: "2026-05-15",
        assets: { html_handling: "none", not_found_handling: "none" },
        vars: { PRIVATE_ORIGIN: privateText },
      },
    ],
    [
      script + "/schedules",
      { schedules: [{ cron: "30,50 14 * * *" }, { cron: "10 15 * * *" }] },
    ],
    [
      env + "/routes?show_zonename=true",
      [
        {
          id: "synthetic-route",
          script: workerName,
          pattern: "unncstudy.online/*",
        },
      ],
    ],
    [
      `/workers/domains?service=${workerName}&environment=production`,
      [
        {
          id: "synthetic-domain",
          service: workerName,
          environment: "production",
          hostname: "unncstudy.online",
        },
      ],
    ],
    [env + "/subdomain", { enabled: false, previews_enabled: false }],
    [
      script + "/deployments",
      {
        deployments: [
          { versions: [{ version_id: activeId, percentage: 100 }] },
        ],
      },
    ],
    [script + "/versions", { items: [{ id: latestVersionId }] }],
  ]);
  for (const bucket of [
    "unncstudy-private-originals",
    "unncstudy-private-clean",
  ]) {
    const path = "/r2/buckets/" + bucket;
    rows.set(path, {
      name: bucket,
      storage_class: "Standard",
      location: "APAC",
    });
    rows.set(path + "/domains/managed", {
      enabled: false,
      domain: "synthetic.r2.dev",
    });
    rows.set(path + "/domains/custom", { domains: [] });
  }
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, ...init });
    assert.ok(url.startsWith(root));
    const value = rows.get(url.slice(root.length));
    assert.notEqual(value, undefined, "fixed endpoint only");
    return Response.json({ success: true, result: value });
  };
  return { state, rows, calls, request, privateText };
}

async function reviewedFixture(phase) {
  const prior = fixture();
  const baseline = {
    ...prior.state,
    databaseId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    snapshotSha256: "6".repeat(64),
    fileAssetsCount: 2,
    previewAssetsCount: 1,
    publicCommit: "cd".repeat(20),
    publicVersion: "v0.5.13",
  };
  const preservedMetadata = (
    await readProductionResourceBindingObservation(
      createProductionResourceMetadataReader({ request: prior.request }),
      baseline,
    )
  ).preservedMetadata;
  const proposal = proposeReviewedResourceBindingDelta({
    sourceCommit,
    baseline,
    preservedMetadata,
  });
  const f = fixture(phase === "candidate");
  let state = { ...baseline, ...f.state };
  if (phase === "applied") {
    state = {
      ...state,
      activeVersionId: candidateId,
      latestVersionId: candidateId,
      bindings: proposal.expectedBindings,
      settingsBindings: proposal.expectedBindings,
      publicCommit: sourceCommit,
      publicVersion: candidateVersion,
    };
    f.rows.get(script + "/settings").bindings = [...bindings, ...additions];
    f.rows.get(script + "/versions").items[0].id = candidateId;
    f.rows.get(script + "/deployments").deployments[0].versions[0].version_id =
      candidateId;
  }
  let now = 1000;
  const inventoryReceiptSha256 = Object.fromEntries(
    additions
      .filter((row) => row.type === "r2_bucket")
      .map((row) => [
        row.bucket_name,
        stagedEvidenceDigest({
          schemaVersion: "unnc-reviewed-r2-inventory-receipt-v1",
          accountId,
          bucketName: row.bucket_name,
          exists: true,
          publicDevelopmentUrlEnabled: false,
          customDomains: [],
          storageClass: "Standard",
        }),
      ]),
  );
  const authority = registerReviewedResourceBindingDelta({
    actionApprovalRoot: {
      read: async (scope) => ({
        schemaVersion: "unnc-reviewed-resource-binding-action-v1",
        ...scope,
        expiresAt: 5000,
        additions: proposal.additions,
        inventoryReceiptSha256,
      }),
    },
    inventoryReader: createProductionBucketInventoryReader({
      request: f.request,
    }),
    now: () => now,
  });
  const options = {
    ...(await readAndVerifyProductionResourceBindingDelta({
      reader: createProductionResourceMetadataReader({ request: f.request }),
      authority,
      proposal,
      phase,
      state,
    })),
    candidateCommit: sourceCommit,
    candidateVersionId: candidateId,
    candidateVersion,
  };
  return {
    baseline,
    state,
    options,
    expire: () => {
      now = 5000;
    },
  };
}

test("candidate observation + independent approval + real inventory adapter permits only exact additions", async () => {
  const f = await reviewedFixture("candidate");
  assert.throws(
    () =>
      assertStagedRetainedState(f.baseline, f.state, {
        candidateVersionId: candidateId,
      }),
    /candidate binding descriptors changed/,
  );
  assert.equal(assertStagedRetainedState(f.baseline, f.state, f.options), true);
  assert.deepEqual(f.state.bindings, f.baseline.bindings);
  assert.deepEqual(f.state.settingsBindings, f.baseline.settingsBindings);
});

test("applied observation keeps snapshot and public build guards while accepting independently approved exact additions", async () => {
  const f = await reviewedFixture("applied");
  assert.throws(
    () =>
      assertSameRetainedState(f.baseline, f.state, {
        candidateCommit: sourceCommit,
        candidateVersion,
      }),
    /binding descriptors changed/,
  );
  assert.equal(assertSameRetainedState(f.baseline, f.state, f.options), true);
  for (const change of [
    { snapshotSha256: "7".repeat(64) },
    { fileAssetsCount: 3 },
    { publicCommit: "ef".repeat(20) },
    { publicVersion: "v0.5.14" },
  ])
    assert.throws(
      () =>
        assertSameRetainedState(
          f.baseline,
          { ...f.state, ...change },
          f.options,
        ),
      /Production state check stopped/,
    );
});

test("state guards reject JSON proof, phase mixing, wrong source/baseline/actual metadata and expiry", async (t) => {
  const f = await reviewedFixture("candidate");
  for (const kind of [
    "clone",
    "source",
    "baseline",
    "actual",
    "active",
    "public",
    "phase",
    "expiry",
  ])
    await t.test(kind, () => {
      let before = f.baseline,
        state = f.state,
        options = f.options;
      if (kind === "clone")
        options = {
          ...options,
          bindingDeltaProof: structuredClone(options.bindingDeltaProof),
        };
      if (kind === "source")
        options = { ...options, candidateCommit: "ef".repeat(20) };
      if (kind === "baseline")
        before = { ...before, snapshotSha256: "7".repeat(64) };
      if (kind === "actual")
        options = {
          ...options,
          bindingDeltaMetadata: {
            ...options.bindingDeltaMetadata,
            preservedMetadata: {
              ...options.bindingDeltaMetadata.preservedMetadata,
              cronSha256: "8".repeat(64),
            },
          },
        };
      if (kind === "active") state = { ...state, activeVersionId: candidateId };
      if (kind === "public") state = { ...state, publicCommit: sourceCommit };
      if (kind === "expiry") f.expire();
      if (kind === "phase")
        assert.throws(() =>
          assertSameRetainedState(
            before,
            {
              ...state,
              activeVersionId: candidateId,
              bindings: state.candidateBindings,
              settingsBindings: state.candidateBindings,
              publicCommit: sourceCommit,
              publicVersion: candidateVersion,
            },
            options,
          ),
        );
      else
        assert.throws(() => assertStagedRetainedState(before, state, options));
    });
});

test("reads version-owned metadata twice, pins old and candidate bindings, only hashes private settings", async () => {
  const f = fixture(true);
  const observed = await readProductionResourceBindingObservation(
    createProductionResourceMetadataReader({ request: f.request }),
    f.state,
  );
  assert.equal(f.calls.length, 18);
  assert.deepEqual(observed.bindings, f.state.bindings);
  assert.deepEqual(observed.candidateBindings, f.state.candidateBindings);
  assert.equal(Object.keys(observed.preservedMetadata).length, 5);
  for (const value of Object.values(observed.preservedMetadata))
    assert.match(value, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(observed).includes(f.privateText));
  for (const c of f.calls) {
    assert.equal(c.method, "GET");
    assert.equal(c.redirect, "error");
    assert.equal(c.body, undefined);
    assert.deepEqual(c.headers, { "Accept-Encoding": "identity" });
    assert.ok(c.signal instanceof AbortSignal);
    assert.ok(!/\/d1\/|\/secrets/.test(c.url));
  }
});

test("only actual owned reader runs; JSON, clone and forged .read have no authority", async () => {
  const f = fixture();
  const handle = createProductionResourceMetadataReader({ request: f.request });
  for (const fake of [
    structuredClone(handle),
    JSON.parse(JSON.stringify(handle)),
    { read: async () => f.state },
  ])
    await assert.rejects(
      readProductionResourceBindingObservation(fake, f.state),
      /metadata unavailable/,
    );
  assert.equal(f.calls.length, 0);
});

test("captures request function and configuration before later replacement", async () => {
  const f = fixture();
  const options = {
    request: f.request,
    timeoutMs: 1000,
    maxResponseBytes: 65536,
  };
  const reader = createProductionResourceMetadataReader(options);
  options.request = () => assert.fail("replacement function executed");
  options.timeoutMs = 0;
  options.maxResponseBytes = 1;
  const observed = await readProductionResourceBindingObservation(
    reader,
    f.state,
  );
  assert.deepEqual(observed.bindings, f.state.bindings);
  assert.equal(f.calls.length, 16);
});

test("rejects concurrent metadata change and mismatched actual active/latest version", async (t) => {
  await t.test("second sweep metadata drift", async () => {
    const f = fixture();
    let settingsReads = 0;
    const request = async (url, init) => {
      if (url.endsWith("/settings") && ++settingsReads === 2)
        f.rows.get(script + "/settings").compatibility_date = "2026-05-16";
      return f.request(url, init);
    };
    await assert.rejects(
      readProductionResourceBindingObservation(
        createProductionResourceMetadataReader({ request }),
        f.state,
      ),
      /metadata unavailable/,
    );
  });
  for (const kind of ["active", "latest"])
    await t.test(kind, async () => {
      const f = fixture();
      if (kind === "active")
        f.rows.get(
          script + "/deployments",
        ).deployments[0].versions[0].version_id = candidateId;
      else f.rows.get(script + "/versions").items[0].id = candidateId;
      await assert.rejects(
        readProductionResourceBindingObservation(
          createProductionResourceMetadataReader({ request: f.request }),
          f.state,
        ),
        /metadata unavailable/,
      );
    });
});

test("rejects incomplete page, redirects, malformed response, stream budget and version aliases", async (t) => {
  for (const kind of [
    "page",
    "redirect",
    "json",
    "oversize",
    "version",
    "binding",
  ])
    await t.test(kind, async () => {
      const f = fixture();
      if (kind === "version")
        f.rows.get(script + "/versions/" + activeId).id = candidateId;
      if (kind === "binding")
        f.rows.get(script + "/settings").bindings = [...bindings, ...additions];
      const request = async (url, init) => {
        if (kind === "page")
          return Response.json({
            success: true,
            result: f.rows.get(url.slice(root.length)),
            result_info: { total_pages: 2 },
          });
        if (kind === "redirect")
          return new Response(null, {
            status: 302,
            headers: { location: "https://public.invalid/" },
          });
        if (kind === "json")
          return new Response("synthetic-private-response", {
            headers: { "content-type": "application/json" },
          });
        if (kind === "oversize")
          return new Response("x".repeat(100), {
            headers: { "content-type": "application/json" },
          });
        return f.request(url, init);
      };
      await assert.rejects(
        readProductionResourceBindingObservation(
          createProductionResourceMetadataReader({
            request,
            maxResponseBytes: kind === "oversize" ? 10 : 65536,
          }),
          f.state,
        ),
        (error) => {
          assert.ok(!error.message.includes("synthetic-private-response"));
          assert.equal(error.cause, undefined);
          return true;
        },
      );
    });
});

test("timeouts also bound a transport/body that ignores abort", async (t) => {
  for (const kind of ["transport", "body"])
    await t.test(kind, async () => {
      const f = fixture();
      const keepAlive = setTimeout(() => {}, 1000);
      try {
        const request = async () =>
          kind === "transport"
            ? new Promise(() => {})
            : new Response(
                new ReadableStream({ pull: () => new Promise(() => {}) }),
                { headers: { "content-type": "application/json" } },
              );
        await assert.rejects(
          readProductionResourceBindingObservation(
            createProductionResourceMetadataReader({ request, timeoutMs: 10 }),
            f.state,
          ),
          /metadata unavailable/,
        );
      } finally {
        clearTimeout(keepAlive);
      }
    });
});

test("actual private bucket metadata builds exact inventory receipt, fixed GET paths only", async () => {
  const f = fixture();
  const reader = createProductionBucketInventoryReader({ request: f.request });
  const receipt = await reader.read(
    { accountId, bucketName: "unncstudy-private-originals" },
    { signal: AbortSignal.timeout(1000) },
  );
  assert.deepEqual(receipt, {
    schemaVersion: "unnc-reviewed-r2-inventory-receipt-v1",
    accountId,
    bucketName: "unncstudy-private-originals",
    exists: true,
    publicDevelopmentUrlEnabled: false,
    customDomains: [],
    storageClass: "Standard",
  });
  assert.equal(f.calls.length, 3);
  for (const c of f.calls) {
    assert.equal(c.method, "GET");
    assert.equal(c.body, undefined);
    assert.deepEqual(c.headers, { "Accept-Encoding": "identity" });
  }
  await assert.rejects(
    reader.read(
      { accountId, bucketName: "unapproved-bucket" },
      { signal: AbortSignal.timeout(1000) },
    ),
    /metadata unavailable/,
  );
  assert.equal(f.calls.length, 3);
});

test("bucket inventory rejects public endpoints, custom domains, wrong class/account and bounded ignored transport", async (t) => {
  for (const kind of [
    "public",
    "custom",
    "class",
    "account",
    "page",
    "timeout",
    "chunk",
    "body",
  ])
    await t.test(kind, async () => {
      const f = fixture();
      const bucketName = "unncstudy-private-clean",
        p = "/r2/buckets/" + bucketName;
      if (kind === "public") f.rows.get(p + "/domains/managed").enabled = true;
      if (kind === "custom")
        f.rows
          .get(p + "/domains/custom")
          .domains.push({ domain: "public.invalid", enabled: false });
      if (kind === "class") f.rows.get(p).storage_class = "InfrequentAccess";
      const keepAlive = setTimeout(() => {}, 1000);
      let cancelled = 0,
        pulls = 0;
      try {
        let request = f.request;
        if (kind === "timeout") request = () => new Promise(() => {});
        if (kind === "page")
          request = async (url, init) =>
            url.endsWith("/domains/custom")
              ? Response.json({
                  success: true,
                  result: { domains: [] },
                  result_info: { count: 0, total_count: 1, total_pages: 1 },
                })
              : f.request(url, init);
        if (kind === "chunk" || kind === "body")
          request = async () =>
            new Response(
              new ReadableStream({
                pull(controller) {
                  ++pulls;
                  if (kind === "body") return new Promise(() => {});
                  if (pulls > 4) controller.close();
                  else controller.enqueue("synthetic-non-byte");
                },
                cancel() {
                  ++cancelled;
                },
              }),
              { headers: { "content-type": "application/json" } },
            );
        const reader = createProductionBucketInventoryReader({
          request,
          timeoutMs: 10,
        });
        await assert.rejects(
          reader.read(
            {
              accountId: kind === "account" ? "aa".repeat(16) : accountId,
              bucketName,
            },
            { signal: AbortSignal.timeout(1000) },
          ),
          /metadata unavailable/,
        );
        if (kind === "chunk" || kind === "body")
          assert.ok(cancelled > 0, "failed/hung actual bodies are cancelled");
        if (kind === "chunk")
          assert.ok(
            pulls <= 6,
            "non-byte streams stop before unbounded accumulation",
          );
      } finally {
        clearTimeout(keepAlive);
      }
    });
});

test("paged newest-first deployment and version lists are accepted", async () => {
  const f = fixture();
  const paged = new Set([script + "/deployments", script + "/versions"]);
  const request = async (url, init) => {
    const path = url.slice(root.length);
    if (!paged.has(path)) return f.request(url, init);
    return Response.json({
      success: true,
      result: f.rows.get(path),
      result_info: {
        page: 1,
        per_page: 10,
        count: 10,
        total_count: 88,
        total_pages: 9,
      },
    });
  };
  const observed = await readProductionResourceBindingObservation(
    createProductionResourceMetadataReader({ request }),
    f.state,
  );
  assert.equal(observed.workerName, workerName);
});
