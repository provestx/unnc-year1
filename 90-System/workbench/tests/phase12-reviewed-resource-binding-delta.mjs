// Entirely synthetic safe metadata; no Worker/resource/secret/content requests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { patchConfig } from "../scripts/patch-production-config.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { stagedEvidenceDigest } from "../scripts/staged-build-provenance.mjs";
import {
  proposeReviewedResourceBindingDelta,
  stage2VariableAdditions,
  registerReviewedResourceBindingDelta,
  productionReviewedResourceBindingDelta,
  verifyReviewedResourceBindingDelta,
  assertReviewedResourceBindingDelta,
} from "../scripts/reviewed-resource-binding-delta.mjs";

const closed = /operation closed/;
const sourceCommit = "ab".repeat(20);
const order = (rows) => rows.sort((a, b) => a.name.localeCompare(b.name));
function fixture(phase = "candidate") {
  const bindings = order([
    {
      name: "DB",
      type: "d1",
      database_id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
      fingerprint: "1".repeat(64),
    },
    { name: "ASSETS", type: "assets", fingerprint: "2".repeat(64) },
    {
      name: "ROUTINE_FIRE",
      type: "durable_object_namespace",
      namespace_id: "158a4130699d4796a8928e6d8f0a19a6",
      class_name: "RoutineFire",
      fingerprint: "3".repeat(64),
    },
    {
      name: "ACCOUNTS_ENABLED",
      type: "plain_text",
      text: "true",
      fingerprint: "4".repeat(64),
    },
    {
      name: "LEGACY_CACHE",
      type: "kv_namespace",
      namespace_id: "synthetic-old-cache",
      unknownSafeMetadata: { region: "preserved" },
      fingerprint: "5".repeat(64),
    },
    ...[
      "REGISTRATION_PASSWORD_HASH",
      "LOGIN_PASSWORD_HASH",
      "SESSION_SECRET",
    ].map((name) => ({ name, type: "secret_text" })),
  ]);
  const baseline = {
    accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
    workerName: "unncstudy-workbench",
    bindings,
    settingsBindings: structuredClone(bindings),
    activeVersionId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    snapshotSha256: "6".repeat(64),
    protectedTaskState: { syntheticOnly: true },
  };
  const preservedMetadata = {
    nonBindingSettingsSha256: "a".repeat(64),
    routesSha256: "b".repeat(64),
    cronSha256: "c".repeat(64),
    assetRetentionSha256: "d".repeat(64),
    authSecretMetadataSha256: "e".repeat(64),
  };
  const proposalInput = { sourceCommit, baseline, preservedMetadata };
  const proposal = proposeReviewedResourceBindingDelta(proposalInput);
  const actualMetadata = {
    accountId: baseline.accountId,
    workerName: baseline.workerName,
    bindings: structuredClone(
      phase === "candidate" ? bindings : proposal.expectedBindings,
    ),
    settingsBindings: structuredClone(
      phase === "candidate" ? bindings : proposal.expectedBindings,
    ),
    preservedMetadata: structuredClone(preservedMetadata),
    ...(phase === "candidate"
      ? { candidateBindings: structuredClone(proposal.expectedBindings) }
      : {}),
  };
  const receipts = Object.fromEntries(
    proposal.additions
      .filter((row) => row.type === "r2_bucket")
      .map((row) => [
        row.bucket_name,
        {
          schemaVersion: "unnc-reviewed-r2-inventory-receipt-v1",
          accountId: baseline.accountId,
          bucketName: row.bucket_name,
          exists: true,
          publicDevelopmentUrlEnabled: false,
          customDomains: [],
          storageClass: "Standard",
        },
      ]),
  );
  const scope = {
    action: "add-exact-material-r2-bindings",
    accountId: baseline.accountId,
    workerName: baseline.workerName,
    sourceCommit,
    baselineSha256: proposal.baselineSha256,
    proposalSha256: proposal.proposalSha256,
    phase,
  };
  const approval = {
    ...scope,
    schemaVersion: "unnc-reviewed-resource-binding-action-v1",
    expiresAt: 100000,
    additions: structuredClone(proposal.additions),
    inventoryReceiptSha256: Object.fromEntries(
      Object.entries(receipts).map(([name, value]) => [
        name,
        stagedEvidenceDigest(value),
      ]),
    ),
  };
  const calls = { approval: 0, inventory: [] };
  let clock = 1000;
  const ports = {
    actionApprovalRoot: {
      read: async (query, { signal }) => {
        calls.approval++;
        assert.deepEqual(query, scope);
        assert.equal(Object.isFrozen(query), true);
        assert.equal(signal instanceof AbortSignal, true);
        return approval;
      },
    },
    inventoryReader: {
      read: async (query, { signal }) => {
        assert.deepEqual(Object.keys(query).sort(), [
          "accountId",
          "bucketName",
        ]);
        assert.equal(query.accountId, baseline.accountId);
        assert.equal(Object.isFrozen(query), true);
        assert.equal(signal instanceof AbortSignal, true);
        calls.inventory.push(query.bucketName);
        return receipts[query.bucketName];
      },
    },
    now: () => clock,
    timeoutMs: 1000,
  };
  const request = { proposal, phase, actualMetadata };
  const assertRequest = {
    sourceCommit,
    baselineSha256: proposal.baselineSha256,
    phase,
    actualMetadata,
  };
  const make = () => registerReviewedResourceBindingDelta(ports);
  const verify = (authority = make(), value = request) =>
    verifyReviewedResourceBindingDelta(authority, value);
  return {
    phase,
    baseline,
    preservedMetadata,
    proposalInput,
    proposal,
    actualMetadata,
    scope,
    approval,
    receipts,
    calls,
    ports,
    request,
    assertRequest,
    make,
    verify,
    setClock: (value) => {
      clock = value;
    },
  };
}

test("pure proposal preserves the complete baseline and pins exact official raw R2 fingerprints", () => {
  const f = fixture();
  const before = structuredClone(f.proposalInput);
  const proposal = proposeReviewedResourceBindingDelta(f.proposalInput);
  assert.deepEqual(f.proposalInput, before);
  assert.equal(proposal.baselineSha256, stagedEvidenceDigest(before.baseline));
  assert.equal(Object.isFrozen(proposal.baseline.bindings[0]), true);
  assert.equal(Object.isFrozen(proposal.preservedMetadata), true);
  assert.deepEqual(proposal.additions, [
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
  ]);
  for (const added of proposal.additions) {
    const actual = proposal.expectedBindings.find(
      (row) => row.name === added.name,
    );
    assert.deepEqual(actual, {
      ...added,
      fingerprint: stagedEvidenceDigest(added),
    });
  }
  assert.deepEqual(
    proposal.expectedBindings.filter(
      (row) => !proposal.additions.some((added) => added.name === row.name),
    ),
    before.baseline.bindings,
  );
  f.baseline.bindings[0].fingerprint = "f".repeat(64);
  assert.notEqual(
    proposal.baseline.bindings[0].fingerprint,
    f.baseline.bindings[0].fingerprint,
  );
});

test("proposal, A-package receipt, JSON and copied registration cannot approve production", async () => {
  const f = fixture();
  const authority = f.make();
  for (const fake of [
    productionReviewedResourceBindingDelta,
    {},
    f.proposal,
    f.approval,
    f.receipts,
    structuredClone(authority),
    JSON.parse(JSON.stringify(authority)),
  ])
    await assert.rejects(f.verify(fake), closed);
  assert.deepEqual(f.calls, { approval: 0, inventory: [] });
});

for (const phase of ["candidate", "applied"])
  test(`${phase} synthetic independent approval verifies all descriptors and creates only an opaque scoped proof`, async () => {
    const f = fixture(phase);
    const proof = await f.verify();
    assert.equal(Object.isFrozen(proof), true);
    assert.deepEqual(proof, {});
    assert.equal(
      assertReviewedResourceBindingDelta(proof, f.assertRequest),
      true,
    );
    assert.deepEqual(f.calls, {
      approval: 2,
      inventory: ["unncstudy-private-originals", "unncstudy-private-clean"],
    });
    for (const fake of [
      {},
      structuredClone(proof),
      JSON.parse(JSON.stringify(proof)),
      f.approval,
      f.proposal,
    ])
      assert.throws(
        () => assertReviewedResourceBindingDelta(fake, f.assertRequest),
        closed,
      );
  });

for (const [name, change] of [
  [
    "account",
    (r) => {
      r.baseline.accountId = "f".repeat(32);
    },
  ],
  [
    "worker",
    (r) => {
      r.baseline.workerName = "other-worker";
    },
  ],
  [
    "source",
    (r) => {
      r.sourceCommit = "main";
    },
  ],
  [
    "settings mismatch",
    (r) => {
      r.baseline.settingsBindings[0].fingerprint = "f".repeat(64);
    },
  ],
  [
    "duplicate old name",
    (r) => {
      r.baseline.bindings.push(r.baseline.bindings[0]);
    },
  ],
  [
    "unfingerprinted old descriptor",
    (r) => {
      delete r.baseline.bindings[0].fingerprint;
    },
  ],
  [
    "missing auth secret",
    (r) => {
      r.baseline.bindings = r.baseline.bindings.filter(
        (row) => row.name !== "SESSION_SECRET",
      );
    },
  ],
  [
    "disabled accounts",
    (r) => {
      r.baseline.bindings.find((row) => row.name === "ACCOUNTS_ENABLED").text =
        "false";
    },
  ],
  [
    "missing routes evidence",
    (r) => {
      delete r.preservedMetadata.routesSha256;
    },
  ],
  [
    "blank cron evidence",
    (r) => {
      r.preservedMetadata.cronSha256 = "";
    },
  ],
  [
    "unexpected metadata evidence",
    (r) => {
      r.preservedMetadata.autoApproved = true;
    },
  ],
  [
    "existing target collision",
    (r) => {
      r.baseline.bindings = order([
        ...r.baseline.bindings,
        {
          name: "MATERIAL_CLEAN",
          type: "r2_bucket",
          bucket_name: "wrong-bucket",
          fingerprint: "9".repeat(64),
        },
      ]);
    },
  ],
])
  test(`proposal rejects ${name} without an approval or mutation capability`, () => {
    const f = fixture();
    change(f.proposalInput);
    assert.throws(
      () => proposeReviewedResourceBindingDelta(f.proposalInput),
      closed,
    );
  });

test("secret value getters are never invoked and value-bearing secret metadata is rejected", () => {
  const f = fixture();
  const row = f.baseline.bindings.find(
    (binding) => binding.type === "secret_text",
  );
  let reads = 0;
  Object.defineProperty(row, "text", {
    enumerable: true,
    get() {
      reads++;
      throw new Error("private-secret");
    },
  });
  assert.throws(
    () => proposeReviewedResourceBindingDelta(f.proposalInput),
    closed,
  );
  assert.equal(reads, 0);
  const g = fixture();
  g.baseline.bindings.find((binding) => binding.type === "secret_text").text =
    "synthetic-secret-value";
  assert.throws(
    () => proposeReviewedResourceBindingDelta(g.proposalInput),
    (error) => {
      assert.match(error.message, closed);
      assert.equal(error.message.includes("secret-value"), false);
      return true;
    },
  );
});

for (const [name, change] of [
  [
    "account",
    (a) => {
      a.accountId = "f".repeat(32);
    },
  ],
  [
    "worker",
    (a) => {
      a.workerName = "other-worker";
    },
  ],
  [
    "action",
    (a) => {
      a.action = "create-resources";
    },
  ],
  [
    "source",
    (a) => {
      a.sourceCommit = "cd".repeat(20);
    },
  ],
  [
    "baseline",
    (a) => {
      a.baselineSha256 = "f".repeat(64);
    },
  ],
  [
    "proposal",
    (a) => {
      a.proposalSha256 = "f".repeat(64);
    },
  ],
  [
    "phase",
    (a) => {
      a.phase = "applied";
    },
  ],
  [
    "expired",
    (a) => {
      a.expiresAt = 1000;
    },
  ],
  [
    "invalid expiry",
    (a) => {
      a.expiresAt = Infinity;
    },
  ],
  [
    "extra approval flag",
    (a) => {
      a.approved = true;
    },
  ],
  [
    "extra delta",
    (a) => {
      a.additions.push({
        name: "OTHER",
        type: "r2_bucket",
        bucket_name: "other-bucket",
      });
    },
  ],
  [
    "replacement delta",
    (a) => {
      a.additions[0].name = "DB";
    },
  ],
  [
    "missing receipt",
    (a) => {
      delete a.inventoryReceiptSha256["unncstudy-private-clean"];
    },
  ],
  [
    "zero receipt",
    (a) => {
      a.inventoryReceiptSha256["unncstudy-private-clean"] = "0".repeat(64);
    },
  ],
])
  test(`wrong action approval ${name} rejects before any inventory read`, async () => {
    const f = fixture();
    change(f.approval);
    await assert.rejects(f.verify(), closed);
    assert.deepEqual(f.calls, { approval: 1, inventory: [] });
  });

for (const [name, change] of [
  [
    "missing bucket",
    (r) => {
      r.exists = false;
    },
  ],
  [
    "wrong account",
    (r) => {
      r.accountId = "f".repeat(32);
    },
  ],
  [
    "other bucket",
    (r) => {
      r.bucketName = "unncstudy-restore-verification-20261013";
    },
  ],
  [
    "public development URL",
    (r) => {
      r.publicDevelopmentUrlEnabled = true;
    },
  ],
  [
    "custom domain",
    (r) => {
      r.customDomains = ["public.example.invalid"];
    },
  ],
  [
    "different class",
    (r) => {
      r.storageClass = "InfrequentAccess";
    },
  ],
  [
    "self-reported digest",
    (r) => {
      r.receiptSha256 = "a".repeat(64);
    },
  ],
])
  test(`inventory ${name} fails the pinned actual receipt`, async () => {
    const f = fixture();
    change(f.receipts["unncstudy-private-originals"]);
    await assert.rejects(f.verify(), closed);
    assert.equal(f.calls.approval, 1);
    assert.deepEqual(f.calls.inventory, ["unncstudy-private-originals"]);
  });

for (const [name, change] of [
  [
    "old binding fingerprint",
    (a) => {
      a.bindings[0].fingerprint = "f".repeat(64);
    },
  ],
  [
    "old settings fingerprint",
    (a) => {
      a.settingsBindings[0].fingerprint = "f".repeat(64);
    },
  ],
  [
    "old unknown safe field",
    (a) => {
      a.candidateBindings.find(
        (r) => r.name === "LEGACY_CACHE",
      ).unknownSafeMetadata.region = "changed";
    },
  ],
  [
    "old namespace",
    (a) => {
      a.candidateBindings.find((r) => r.name === "ROUTINE_FIRE").namespace_id =
        "changed";
    },
  ],
  [
    "remove old secret",
    (a) => {
      a.candidateBindings = a.candidateBindings.filter(
        (r) => r.name !== "SESSION_SECRET",
      );
    },
  ],
  [
    "new extra binding",
    (a) => {
      a.candidateBindings = order([
        ...a.candidateBindings,
        {
          name: "OTHER",
          type: "r2_bucket",
          bucket_name: "other",
          fingerprint: "f".repeat(64),
        },
      ]);
    },
  ],
  [
    "new omitted binding",
    (a) => {
      a.candidateBindings = a.candidateBindings.filter(
        (r) => r.name !== "MATERIAL_CLEAN",
      );
    },
  ],
  [
    "same name wrong bucket",
    (a) => {
      a.candidateBindings.find((r) => r.name === "MATERIAL_CLEAN").bucket_name =
        "other";
    },
  ],
  [
    "r2 alias type",
    (a) => {
      a.candidateBindings.find((r) => r.name === "MATERIAL_CLEAN").type = "r2";
    },
  ],
  [
    "raw jurisdiction with updated fingerprint",
    (a) => {
      const r = a.candidateBindings.find((r) => r.name === "MATERIAL_CLEAN");
      r.jurisdiction = "eu";
      const { fingerprint: ignored, ...raw } = r;
      void ignored;
      r.fingerprint = stagedEvidenceDigest(raw);
    },
  ],
  [
    "wrong new fingerprint",
    (a) => {
      a.candidateBindings.find((r) => r.name === "MATERIAL_CLEAN").fingerprint =
        "f".repeat(64);
    },
  ],
  [
    "candidate applied to active prematurely",
    (a) => {
      a.bindings = structuredClone(a.candidateBindings);
    },
  ],
  [
    "extra resource body",
    (a) => {
      a.rawSecrets = {};
    },
  ],
])
  test(`actual metadata ${name} cannot pass by string/name normalization`, async () => {
    const f = fixture();
    change(f.actualMetadata);
    await assert.rejects(f.verify(), closed);
    assert.deepEqual(f.calls, { approval: 0, inventory: [] });
  });

for (const field of [
  "nonBindingSettingsSha256",
  "routesSha256",
  "cronSha256",
  "assetRetentionSha256",
  "authSecretMetadataSha256",
])
  test(`${field} drift prevents candidate and applied verification`, async () => {
    for (const phase of ["candidate", "applied"]) {
      const f = fixture(phase);
      f.actualMetadata.preservedMetadata[field] = "f".repeat(64);
      await assert.rejects(f.verify(), closed);
      assert.equal(f.calls.approval, 0);
    }
  });

test("tampered proposal cannot update an approved delta or baseline digest", async () => {
  for (const change of [
    (p) => {
      p.additions[0].bucket_name = "other";
    },
    (p) => {
      p.baseline.bindings[0].fingerprint = "f".repeat(64);
    },
    (p) => {
      p.expectedBindings.pop();
    },
  ]) {
    const f = fixture();
    const p = structuredClone(f.proposal);
    change(p);
    await assert.rejects(
      f.verify(f.make(), { ...f.request, proposal: p }),
      closed,
    );
    assert.equal(f.calls.approval, 0);
  }
});

test("action expiry and approval drift across inventory awaits close verification", async () => {
  for (const change of [
    (f) => {
      f.setClock(100000);
    },
    (f) => {
      f.approval.expiresAt++;
    },
    (f) => {
      f.approval.inventoryReceiptSha256["unncstudy-private-originals"] =
        "f".repeat(64);
    },
  ]) {
    const f = fixture();
    const read = f.ports.inventoryReader.read;
    f.ports.inventoryReader.read = async (...arguments_) => {
      const receipt = await read(...arguments_);
      if (arguments_[0].bucketName === "unncstudy-private-clean") change(f);
      return receipt;
    };
    await assert.rejects(f.verify(), closed);
    assert.equal(f.calls.approval, 2);
  }
});

test("proofs bind exact scope, phase, actual data and their approval expiry", async () => {
  const f = fixture();
  const proof = await f.verify();
  for (const changed of [
    { sourceCommit: "cd".repeat(20) },
    { baselineSha256: "f".repeat(64) },
    { phase: "applied" },
  ])
    assert.throws(
      () =>
        assertReviewedResourceBindingDelta(proof, {
          ...f.assertRequest,
          ...changed,
        }),
      closed,
    );
  f.actualMetadata.candidateBindings[0].fingerprint = "f".repeat(64);
  assert.throws(
    () => assertReviewedResourceBindingDelta(proof, f.assertRequest),
    closed,
  );
  const g = fixture();
  const other = await g.verify();
  g.setClock(100000);
  assert.throws(
    () => assertReviewedResourceBindingDelta(other, g.assertRequest),
    closed,
  );
});

test("registered functions are captured and request snapshots cannot drift during reads", async () => {
  const f = fixture();
  const authority = f.make();
  f.ports.actionApprovalRoot.read = () => {
    throw new Error("redirected root");
  };
  f.ports.inventoryReader.read = () => {
    throw new Error("redirected inventory");
  };
  const proof = await f.verify(authority);
  assert.equal(
    assertReviewedResourceBindingDelta(proof, f.assertRequest),
    true,
  );
  const g = fixture();
  const read = g.ports.actionApprovalRoot.read;
  g.ports.actionApprovalRoot.read = (...arguments_) => {
    g.request.phase = "applied";
    return read(...arguments_);
  };
  const genuine = await g.verify();
  assert.equal(
    assertReviewedResourceBindingDelta(genuine, g.assertRequest),
    true,
  );
});

test("uncooperative inventory timeout cannot mint a late proof", async () => {
  const f = fixture();
  let resolve;
  f.ports.inventoryReader.read = () =>
    new Promise((done) => {
      resolve = done;
    });
  f.ports.timeoutMs = 10;
  await assert.rejects(f.verify(), closed);
  resolve(f.receipts["unncstudy-private-originals"]);
  await new Promise((done) => setImmediate(done));
  assert.equal(f.calls.approval, 1);
});

test("missing ports, common root/store and private port exceptions all remain closed", async () => {
  assert.throws(() => registerReviewedResourceBindingDelta(), closed);
  const f = fixture();
  for (const extra of [
    { inventoryReader: f.ports.actionApprovalRoot },
    { now: null },
    { timeoutMs: 30001 },
    { timeoutMs: 0 },
  ])
    assert.throws(
      () => registerReviewedResourceBindingDelta({ ...f.ports, ...extra }),
      closed,
    );
  f.ports.actionApprovalRoot.read = () => {
    throw new Error("synthetic-private-token");
  };
  await assert.rejects(f.verify(), (error) => {
    assert.match(error.message, closed);
    assert.equal(error.cause, undefined);
    assert.equal(error.message.includes("token"), false);
    return true;
  });
});

test("non-JSON baselines and accessors reject without invoking untrusted getters", () => {
  for (const value of [
    NaN,
    new Date(0),
    new Uint8Array([1]),
    Array(2),
    Object.assign([1], { extra: true }),
  ]) {
    const f = fixture();
    f.baseline.other = value;
    assert.throws(
      () => proposeReviewedResourceBindingDelta(f.proposalInput),
      closed,
    );
  }
  const f = fixture();
  let called = false;
  Object.defineProperty(f.baseline, "other", {
    enumerable: true,
    get() {
      called = true;
      throw new Error("private value");
    },
  });
  assert.throws(
    () => proposeReviewedResourceBindingDelta(f.proposalInput),
    closed,
  );
  assert.equal(called, false);
});

test("candidate config requires explicit opt-in and only adds reviewed R2 and initial variables", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-s3-config-"));
  const cwd = process.cwd();
  const input = {
    vars: { ORIGINAL: "keep" },
    r2_buckets: [{ binding: "OLD_R2", bucket_name: "synthetic-old" }],
    d1_databases: [{ binding: "DB", database_id: "synthetic" }],
    triggers: { crons: ["30,50 14 * * *", "10 15 * * *"] },
  };
  try {
    process.chdir(dir);
    fs.mkdirSync("dist/server", { recursive: true });
    fs.mkdirSync("data");
    fs.writeFileSync(
      "data/cloud-settings.json",
      JSON.stringify({ domain: "synthetic.invalid", database_id: "synthetic" }),
    );
    const reset = () =>
      fs.writeFileSync("dist/server/wrangler.json", JSON.stringify(input));
    const read = () =>
      JSON.parse(fs.readFileSync("dist/server/wrangler.json", "utf8"));
    reset();
    patchConfig();
    assert.deepEqual(read().r2_buckets, input.r2_buckets);
    assert.equal(read().vars.STAGE2_ACCESS_ENABLED, undefined);
    reset();
    assert.throws(() => patchConfig({ approve1_0Bindings: "true" }), /opt-in/);
    reset();
    patchConfig({ approve1_0Bindings: true });
    const result = read();
    assert.deepEqual(result.r2_buckets.slice(0, 1), input.r2_buckets);
    assert.equal(result.r2_buckets.length, 3);
    assert.equal(result.vars.STAGE2_ACCESS_ENABLED, "true");
    assert.equal(result.vars.STAGE2_MAINTENANCE_ENABLED, "false");
    assert.deepEqual(result.d1_databases, input.d1_databases);
    assert.deepEqual(result.triggers, input.triggers);
    patchConfig({ approve1_0Bindings: true });
    assert.deepEqual(read(), result);
    result.r2_buckets[1] = {
      bucket_name: result.r2_buckets[1].bucket_name,
      binding: result.r2_buckets[1].binding,
    };
    fs.writeFileSync("dist/server/wrangler.json", JSON.stringify(result));
    patchConfig({ approve1_0Bindings: true });
    assert.deepEqual(read().r2_buckets, result.r2_buckets);
    result.r2_buckets[1].bucket_name = "wrong";
    fs.writeFileSync("dist/server/wrangler.json", JSON.stringify(result));
    assert.throws(() => patchConfig({ approve1_0Bindings: true }), /conflicts/);
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("large PDF container configuration is explicit, private, serial, and conflict checked", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-container-config-")),
    cwd = process.cwd();
  const input = {
    vars: { ORIGINAL: "keep" },
    durable_objects: {
      bindings: [{ name: "ROUTINE_FIRE", class_name: "RoutineFire" }],
    },
    migrations: [
      { tag: "v1-routine-fire", new_sqlite_classes: ["RoutineFire"] },
    ],
  };
  try {
    process.chdir(dir);
    fs.mkdirSync("dist/server", { recursive: true });
    fs.mkdirSync("data");
    fs.writeFileSync(
      "data/cloud-settings.json",
      JSON.stringify({ domain: "synthetic.invalid", database_id: "synthetic" }),
    );
    const reset = () =>
      fs.writeFileSync("dist/server/wrangler.json", JSON.stringify(input));
    const read = () =>
      JSON.parse(fs.readFileSync("dist/server/wrangler.json", "utf8"));
    reset();
    patchConfig();
    assert.equal(read().containers, undefined);
    assert.throws(
      () => patchConfig({ prepareLargePdfContainer: "true" }),
      /opt-in/,
    );
    reset();
    patchConfig({ prepareLargePdfContainer: true });
    const result = read();
    assert.deepEqual(result.durable_objects.bindings, [
      ...input.durable_objects.bindings,
      { name: "LARGE_PDF_CONTAINER", class_name: "LargePdfContainer" },
    ]);
    assert.deepEqual(result.migrations, [
      ...input.migrations,
      { tag: "v2-large-pdf", new_sqlite_classes: ["LargePdfContainer"] },
    ]);
    assert.equal(result.containers[0].instance_type, "basic");
    assert.equal(result.containers[0].max_instances, 1);
    assert.equal(result.vars.LARGE_UPLOADS_ENABLED, undefined);
    patchConfig({ prepareLargePdfContainer: true });
    assert.deepEqual(read(), result);
    result.containers[0].max_instances = 2;
    fs.writeFileSync("dist/server/wrangler.json", JSON.stringify(result));
    assert.throws(
      () => patchConfig({ prepareLargePdfContainer: true }),
      /conflicts/,
    );
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const name of ["STAGE2_ACCESS_ENABLED", "STAGE2_MAINTENANCE_ENABLED"]) {
  test(`candidate rejects unapproved ${name} value even with recomputed fingerprint`, async () => {
    const f = fixture();
    const row = f.actualMetadata.candidateBindings.find(
      (row) => row.name === name,
    );
    row.text = row.text === "true" ? "false" : "true";
    const raw = { ...row };
    delete raw.fingerprint;
    row.fingerprint = stagedEvidenceDigest(raw);
    await assert.rejects(f.verify(), closed);
    assert.equal(f.calls.inventory.length, 0);
  });
}
