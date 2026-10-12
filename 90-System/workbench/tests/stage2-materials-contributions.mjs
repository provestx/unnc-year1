// Synthetic pure withdrawal/restoration plans; no durable or live data writes.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  app,
  fixture,
  ids,
  principal,
  loadMaterialModules,
  requireFromApp,
} from "./stage2-materials-helper.mjs";

const m = await loadMaterialModules();
after(m.cleanup);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-contributions-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const { build } = createRequire(
  requireFromApp.resolve("wrangler/package.json"),
)("esbuild");
await build({
  entryPoints: [path.join(app, "lib/materials/contributions.ts")],
  outfile: path.join(temp, "contributions.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { planContributionWithdrawal, planMaterialRestoration } = await import(
  pathToFileURL(path.join(temp, "contributions.mjs"))
);
const withdrawnAt = "2026-10-12T01:00:00Z";
const deadline = "2026-11-11T01:00:00.000Z";
const secondReceipt = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const otherReceipt = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function verifiedReference(accountId, receiptId = ids.receipt) {
  const f = await fixture(m.primitives);
  f.receipt.accountId = accountId;
  f.receipt.receiptId = receiptId;
  f.original.original.ownerId = accountId;
  f.repository.receipt = async (ownerId, versionId) =>
    ownerId === accountId && versionId === ids.version ? f.receipt : null;
  const service = new m.service.MaterialService(f.repository, f.storage);
  const eligibility = await service.eligibility(
    principal(accountId),
    ids.version,
  );
  assert.equal(eligibility.eligible, true);
  return { accountId, eligibility };
}
const owner = await verifiedReference(ids.owner);
const ownerSecond = await verifiedReference(ids.owner, secondReceipt);
const other = await verifiedReference(ids.stranger, otherReceipt);
const input = (references = [owner], overrides = {}) => ({
  ownerId: ids.owner,
  materialVersionId: ids.version,
  references,
  referencesComplete: true,
  withdrawnAt,
  ...overrides,
});
const restoreInput = (now, overrides = {}) => ({
  ownerId: ids.owner,
  materialVersionId: ids.version,
  withdrawnAt,
  now,
  ...overrides,
});

test("withdrawing every own verified receipt revokes qualification in the plan and only designs a 30-day restore bin", () => {
  const references = structuredClone([owner, ownerSecond, owner]);
  const before = structuredClone(references);
  const plan = planContributionWithdrawal(principal(), input(references));
  assert.deepEqual(plan, {
    ownerId: ids.owner,
    materialVersionId: ids.version,
    revokeReceiptIds: [ids.receipt, secondReceipt].sort(),
    eligibilityAfter: "revoked",
    sharedMaterial: "trash_restore_only",
    reason: "no_other_valid_contributor",
    retentionUntil: deadline,
    permanentCleanupRequiresConfirmation: true,
  });
  assert.deepEqual(references, before);
});

test("another server-qualified contributor retains the shared material before or after clean pages become ready", () => {
  for (const cleanState of ["failed", "pending", "partial", "ready"]) {
    const references = [
      owner,
      {
        ...other,
        eligibility: { ...other.eligibility, cleanState },
      },
    ];
    const plan = planContributionWithdrawal(principal(), input(references));
    assert.deepEqual(plan.revokeReceiptIds, [ids.receipt]);
    assert.equal(plan.eligibilityAfter, "revoked");
    assert.equal(plan.sharedMaterial, "retain");
    assert.equal(plan.reason, "other_valid_contributor");
    assert.equal(plan.retentionUntil, null);
  }
});

test("an ineligible uploader does not retain qualification or count as another valid reference", () => {
  for (const reason of ["upload_required", "version_mismatch", "reclaimed"]) {
    const inactive = {
      ...other,
      eligibility: {
        ...other.eligibility,
        eligible: false,
        reason,
        receiptId: null,
        availablePages: [],
        initialQuestions: "unavailable",
      },
    };
    const plan = planContributionWithdrawal(
      principal(),
      input([owner, inactive]),
    );
    assert.equal(plan.eligibilityAfter, "revoked");
    assert.equal(plan.sharedMaterial, "trash_restore_only");
  }
});

test("a complete snapshot without an active own receipt cannot authorize withdrawal or trash", () => {
  const inactiveOwner = {
    ...owner,
    eligibility: {
      ...owner.eligibility,
      eligible: false,
      reason: "upload_required",
      receiptId: null,
      availablePages: [],
      initialQuestions: "unavailable",
    },
  };
  for (const references of [
    [],
    [other],
    [inactiveOwner],
    [inactiveOwner, other],
  ]) {
    const plan = planContributionWithdrawal(principal(), input(references));
    assert.deepEqual(plan.revokeReceiptIds, []);
    assert.equal(plan.eligibilityAfter, "undetermined");
    assert.equal(plan.sharedMaterial, "retain");
    assert.equal(plan.retentionUntil, null);
    assert.equal(plan.reason, "references_unverified");
  }
});

test("missing, malformed or mismatched server snapshots retain material and cannot certify complete owner revocation", () => {
  for (const malformed of [
    null,
    { accountId: "unverified-account", eligibility: owner.eligibility },
    { ...owner, eligibility: null },
    { ...owner, eligibility: { ...owner.eligibility, receiptId: null } },
    {
      ...owner,
      eligibility: { ...owner.eligibility, reason: "upload_required" },
    },
    {
      ...owner,
      eligibility: {
        ...owner.eligibility,
        materialVersionId: ids.otherVersion,
      },
    },
  ]) {
    const plan = planContributionWithdrawal(
      principal(),
      input([owner, malformed]),
    );
    assert.equal(plan.sharedMaterial, "retain");
    assert.equal(plan.reason, "references_unverified");
    assert.equal(plan.eligibilityAfter, "undetermined");
  }
  const incomplete = planContributionWithdrawal(
    principal(),
    input([owner], { referencesComplete: false }),
  );
  assert.equal(incomplete.sharedMaterial, "retain");
  assert.equal(incomplete.eligibilityAfter, "undetermined");
  for (const badOther of [
    { ...other, eligibility: null },
    {
      ...other,
      eligibility: {
        ...other.eligibility,
        materialVersionId: ids.otherVersion,
      },
    },
  ]) {
    const plan = planContributionWithdrawal(
      principal(),
      input([owner, badOther]),
    );
    assert.equal(plan.sharedMaterial, "retain");
    assert.equal(plan.reason, "references_unverified");
    assert.equal(plan.eligibilityAfter, "revoked");
  }
});

test("a conflicting receipt never re-enters the revocation plan through duplicate rows", () => {
  const collision = {
    ...other,
    eligibility: { ...other.eligibility, receiptId: ids.receipt },
  };
  for (const references of [
    [owner, collision, owner],
    [collision, owner, collision, owner],
  ]) {
    const plan = planContributionWithdrawal(principal(), input(references));
    assert.deepEqual(plan.revokeReceiptIds, []);
    assert.equal(plan.sharedMaterial, "retain");
    assert.equal(plan.eligibilityAfter, "undetermined");
  }
});

test("withdrawal and restore require the trusted owner and upload capability, including administrators", () => {
  const denied = [
    principal(ids.stranger),
    principal(ids.stranger, {
      role: "administrator",
      capabilities: [
        "own:uploads:write",
        "business:manage",
        "business:body:read",
      ],
    }),
    principal(ids.owner, { dataOwner: ids.stranger }),
    principal(ids.owner, { capabilities: [] }),
    {
      kind: "legacy_admin",
      accountId: null,
      dataOwner: "legacy:admin",
      capabilities: [],
    },
  ];
  for (const actor of denied) {
    assert.throws(() => planContributionWithdrawal(actor, input()), {
      code: "FORBIDDEN",
    });
    assert.throws(
      () => planMaterialRestoration(actor, restoreInput(withdrawnAt)),
      { code: "FORBIDDEN" },
    );
  }
  assert.equal(
    planContributionWithdrawal(
      principal(ids.owner, { role: "administrator" }),
      input(),
    ).eligibilityAfter,
    "revoked",
  );
});

test("the exclusive 30-day restore deadline never restores upload qualification or authorizes permanent cleanup", () => {
  for (const [now, allowed] of [
    ["2026-10-12T00:59:59.999Z", false],
    [withdrawnAt, true],
    ["2026-11-11T00:59:59.999Z", true],
    [deadline, false],
    ["2026-11-12T01:00:00Z", false],
  ]) {
    assert.deepEqual(planMaterialRestoration(principal(), restoreInput(now)), {
      restoreAllowed: allowed,
      retentionUntil: deadline,
      eligibilityRestored: false,
      permanentCleanupRequiresConfirmation: true,
    });
  }
  assert.equal(
    planMaterialRestoration(
      principal(),
      restoreInput("2026-11-11T09:00:00+08:00"),
    ).restoreAllowed,
    false,
  );
  for (const bad of ["2026-10-12", "not-an-instant", "2026-10-12T01:00:00"]) {
    assert.throws(
      () =>
        planContributionWithdrawal(
          principal(),
          input([owner], { withdrawnAt: bad }),
        ),
      { code: "INVALID_INPUT" },
    );
    assert.throws(
      () => planMaterialRestoration(principal(), restoreInput(bad)),
      { code: "INVALID_INPUT" },
    );
  }
});

test("the plan itself changes no receipt; the existing service denies clean and question reads once a receipt is revoked", async () => {
  const f = await fixture(m.primitives);
  const service = new m.service.MaterialService(f.repository, f.storage);
  const before = await service.eligibility(principal(), ids.version);
  const plan = planContributionWithdrawal(
    principal(),
    input([{ accountId: ids.owner, eligibility: before }]),
  );
  assert.deepEqual(plan.revokeReceiptIds, [ids.receipt]);
  assert.equal(f.receipt.revokedAt, null);
  assert.equal(
    (await service.eligibility(principal(), ids.version)).eligible,
    true,
  );
  // Apply only to an in-memory fixture to check existing receipt enforcement.
  f.receipt.revokedAt = withdrawnAt;
  assert.equal(
    (await service.eligibility(principal(), ids.version)).eligible,
    false,
  );
  await assert.rejects(service.cleanPage(principal(), ids.version, 1), {
    code: "UPLOAD_REQUIRED",
  });
  await assert.rejects(service.initialQuestions(principal(), ids.version), {
    code: "UPLOAD_REQUIRED",
  });
  assert.deepEqual(f.calls.storageReads, []);
  assert.equal(
    planMaterialRestoration(principal(), restoreInput(withdrawnAt))
      .eligibilityRestored,
    false,
  );
  assert.equal(
    (await service.eligibility(principal(), ids.version)).eligible,
    false,
  );
});

test("deleted contributors render anonymously without the old account ID, display name or unescaped HTML", () => {
  const { createElement } = requireFromApp("react");
  const { renderToStaticMarkup } = requireFromApp("react-dom/server");
  const render = (contributor) =>
    renderToStaticMarkup(
      createElement(m.badge.ContributorBadge, { contributor }),
    );
  const oldName = '<script>alert("retired-contributor")</script>';
  const html = render({
    accountId: ids.owner,
    displayName: oldName,
    deleted: true,
  });
  assert.equal(render({ deleted: true }), html);
  assert.match(html, /贡献者：匿名/);
  for (const forbidden of [
    ids.owner,
    "data-contributor-account-id",
    "retired-contributor",
    "<script>",
    "&lt;script&gt;",
  ]) {
    assert.equal(html.includes(forbidden), false);
  }
  const active = render({ accountId: ids.owner, displayName: oldName });
  assert.match(active, /data-contributor-account-id=/);
  assert.match(active, /&lt;script&gt;/);
  assert.equal(active.includes("<script>"), false);
  assert.equal(render(null), "");
});
