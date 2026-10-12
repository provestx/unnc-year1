// Synthetic read-only storage and trusted proof fixtures; no live data.
import { test, after } from "node:test";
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-display-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const { build } = createRequire(
  requireFromApp.resolve("wrangler/package.json"),
)("esbuild");
const outfile = path.join(temp, "display.mjs");
await build({
  entryPoints: [path.join(app, "lib/materials/display.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { selectMaterialPreview } = await import(pathToFileURL(outfile));
const code = (value) => (error) => error.code === value;

async function setup() {
  const f = await fixture(m.primitives);
  const service = new m.service.MaterialService(f.repository, f.storage, {
    questionEvidence: m.service.questionEvidenceVerifier(async () => ({
      materialVersionId: ids.version,
      manifestRevision: f.manifest.revision,
      questionSetSha256: f.questionSetSha256,
      pages: [
        {
          materialVersionId: ids.version,
          manifestRevision: f.manifest.revision,
          page: 1,
          cleanPageSha256: f.cleanHash,
          excerptHashes: [f.excerptHash],
        },
      ],
    })),
    auditOwner: async () => ids.owner,
  });
  return { ...f, service };
}

test("personal original stays preferred before and after verified cleaning", async () => {
  for (const state of ["pending", "failed", "partial", "ready"]) {
    const f = await setup();
    if (state === "ready") {
      f.version.pageCount = 1;
      f.manifest.pages = f.manifest.pages.slice(0, 1);
    } else if (state !== "partial") {
      f.manifest.pages = [1, 2].map((page) => ({
        page,
        state: state === "pending" ? "pending" : "blocked",
        cleanRef: null,
        reason: "NO_TRUSTED_INDEPENDENT_BASE",
      }));
    }
    f.manifest.state = state;
    const descriptor = await f.service.personalOriginal(
      principal(),
      ids.version,
    );
    assert.deepEqual(descriptor, {
      materialVersionId: ids.version,
      receiptId: ids.receipt,
      originalId: ids.original,
    });
    const access = await f.service.eligibility(principal(), ids.version);
    const display = selectMaterialPreview(ids.version, access, descriptor);
    assert.equal(display.preferred, "private_original", state);
    assert.equal(display.originalId, ids.original);
    assert.deepEqual(
      display.cleanPages,
      ["ready", "partial"].includes(state) ? [1] : [],
    );
    assert.equal(display.initialReady, ["ready", "partial"].includes(state));
    assert.deepEqual(f.calls.storageReads, []);
    assert.equal(JSON.stringify(descriptor).includes("private/"), false);
    assert.equal(
      JSON.stringify(descriptor).includes("SYNTHETIC_ORIGINAL"),
      false,
    );
  }
});

test("another qualified uploader sees only clean pages and proven initial questions", async () => {
  const f = await setup();
  const ownDescriptor = await f.service.personalOriginal(
    principal(),
    ids.version,
  );
  const otherOriginalId = ids.otherVersion;
  const otherReceiptId = ids.set;
  const otherOriginal = structuredClone(f.original);
  otherOriginal.original.originalId = otherOriginalId;
  otherOriginal.original.ownerId = ids.stranger;
  otherOriginal.original.privateStorageKey = `private/${ids.stranger}/original`;
  const otherReceipt = {
    ...f.receipt,
    receiptId: otherReceiptId,
    accountId: ids.stranger,
    originalId: otherOriginalId,
  };
  f.repository.receipt = async (owner, version) =>
    version === ids.version
      ? owner === ids.owner
        ? f.receipt
        : owner === ids.stranger
          ? otherReceipt
          : null
      : null;
  f.repository.original = async (id) =>
    id === ids.original
      ? f.original
      : id === otherOriginalId
        ? otherOriginal
        : null;
  const access = await f.service.eligibility(
    principal(ids.stranger),
    ids.version,
  );
  const display = selectMaterialPreview(ids.version, access, ownDescriptor);
  assert.equal(display.preferred, "verified_clean");
  assert.equal(display.originalId, null);
  assert.deepEqual(display.cleanPages, [1]);
  assert.equal(
    (await f.service.personalOriginal(principal(ids.stranger), ids.version))
      .originalId,
    otherOriginalId,
  );
  assert.equal(
    await (
      await f.service.cleanPage(principal(ids.stranger), ids.version, 1)
    ).text(),
    new TextDecoder().decode(f.cleanBytes),
  );
  assert.equal(
    (await f.service.initialQuestions(principal(ids.stranger), ids.version))
      .setId,
    ids.set,
  );
  await assert.rejects(
    f.service.original(principal(ids.stranger), ids.original),
    code("NOT_FOUND"),
  );
  assert.equal(
    f.calls.storageReads.includes(f.original.original.privateStorageKey),
    false,
  );
});

test("unqualified users and administrators have no personal descriptor or body bypass", async () => {
  for (const actor of [
    principal(ids.stranger),
    principal(ids.stranger, {
      role: "administrator",
      capabilities: ["business:body:read"],
    }),
  ]) {
    const f = await setup();
    assert.equal(await f.service.personalOriginal(actor, ids.version), null);
    const access = await f.service.eligibility(actor, ids.version);
    assert.equal(
      selectMaterialPreview(ids.version, access).preferred,
      "unavailable",
    );
    await assert.rejects(
      f.service.original(actor, ids.original),
      code("NOT_FOUND"),
    );
    await assert.rejects(
      f.service.cleanPage(actor, ids.version, 1),
      code("UPLOAD_REQUIRED"),
    );
    await assert.rejects(
      f.service.initialQuestions(actor, ids.version),
      code("UPLOAD_REQUIRED"),
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
  const f = await setup();
  const unauthenticated = {
    kind: "preview",
    accountId: null,
    dataOwner: null,
    capabilities: [],
  };
  await assert.rejects(
    f.service.personalOriginal(unauthenticated, ids.version),
    code("FORBIDDEN"),
  );
  assert.deepEqual(f.calls.metadataReads, []);
});

test("without a trusted clean source only the uploader's own original remains available", async () => {
  const f = await setup();
  f.manifest.state = "failed";
  f.manifest.pages = [1, 2].map((page) => ({
    page,
    state: "blocked",
    cleanRef: null,
    reason: "NO_TRUSTED_INDEPENDENT_BASE",
  }));
  const descriptor = await f.service.personalOriginal(principal(), ids.version);
  const access = await f.service.eligibility(principal(), ids.version);
  assert.equal(
    selectMaterialPreview(ids.version, access, descriptor).preferred,
    "private_original",
  );
  await assert.rejects(
    f.service.cleanPage(principal(), ids.version, 1),
    code("UNAVAILABLE"),
  );
  assert.equal(
    await f.service.initialQuestions(principal(), ids.version),
    null,
  );
  assert.equal(
    await f.service.personalOriginal(principal(ids.stranger), ids.version),
    null,
  );
  await assert.rejects(
    f.service.original(principal(ids.stranger), ids.original),
    code("NOT_FOUND"),
  );
  assert.deepEqual(f.calls.storageReads, []);
});

test("original metadata hook reuses exact receipt and owner validation", async () => {
  for (const change of [
    (f) => {
      f.receipt.revokedAt = "2026-10-12T01:02:00Z";
    },
    (f) => {
      f.receipt.committedAt = null;
    },
    (f) => {
      f.receipt.materialVersionId = ids.otherVersion;
    },
    (f) => {
      f.receipt.serverSha256 = "0".repeat(64);
    },
    (f) => {
      f.receipt.byteLength++;
    },
    (f) => {
      f.receipt.accountId = ids.stranger;
    },
    (f) => {
      f.original.original.ownerId = ids.stranger;
    },
    (f) => {
      f.original.intakeId = ids.otherVersion;
    },
    (f) => {
      f.repository.original = async () => null;
    },
  ]) {
    const f = await setup();
    change(f);
    assert.equal(
      await f.service.personalOriginal(principal(), ids.version),
      null,
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("stale, cross-version and extra-field descriptors fail closed", async () => {
  const f = await setup();
  const descriptor = await f.service.personalOriginal(principal(), ids.version);
  const access = await f.service.eligibility(principal(), ids.version);
  for (const candidate of [
    { ...descriptor, materialVersionId: ids.otherVersion },
    { ...descriptor, receiptId: ids.otherVersion },
    { ...descriptor, originalId: "https://synthetic.invalid/private" },
    { ...descriptor, privateStorageKey: f.original.original.privateStorageKey },
  ]) {
    assert.equal(
      selectMaterialPreview(ids.version, access, candidate).originalId,
      null,
    );
  }
  assert.equal(
    selectMaterialPreview(ids.otherVersion, access, descriptor).preferred,
    "unavailable",
  );
  assert.equal(
    selectMaterialPreview(ids.version, null, descriptor).preferred,
    "unavailable",
  );
  f.receipt.revokedAt = "2026-10-12T01:02:00Z";
  const revokedAccess = await f.service.eligibility(principal(), ids.version);
  assert.equal(
    selectMaterialPreview(ids.version, revokedAccess, descriptor).preferred,
    "unavailable",
  );
  assert.equal(
    await f.service.personalOriginal(principal(), ids.version),
    null,
  );
  await assert.rejects(
    f.service.cleanPage(principal(), ids.version, 1),
    code("UPLOAD_REQUIRED"),
  );
});

test("missing clean proof never falls back to a personal original for sharing or questions", async () => {
  const f = await setup();
  const before = structuredClone(f.stored);
  f.storageValues.set(f.cleanRef, f.originalBytes);
  await assert.rejects(
    f.service.cleanPage(principal(), ids.version, 1),
    code("UNAVAILABLE"),
  );
  assert.equal(
    f.calls.storageReads.includes(f.original.original.privateStorageKey),
    false,
  );
  assert.deepEqual(f.stored, before);
  f.repository.initialCandidates = async () => {
    throw Error("UNAVAILABLE_QUESTION_METADATA");
  };
  assert.equal(
    (await f.service.personalOriginal(principal(), ids.version)).originalId,
    ids.original,
  );
  const descriptor = await f.service.personalOriginal(principal(), ids.version);
  const access = await f.service.eligibility(principal(), ids.version);
  assert.equal(access.eligible, true);
  assert.equal(access.initialQuestions, "unavailable");
  const display = selectMaterialPreview(ids.version, access, descriptor);
  assert.equal(display.preferred, "private_original");
  assert.equal(display.initialReady, false);
  assert.equal(
    await f.service.initialQuestions(principal(), ids.version),
    null,
  );
});

test("private original and qualified clean responses cannot enter a shared cache", async () => {
  const f = await setup();
  const before = structuredClone(f.stored);
  for (const response of [
    await f.service.original(principal(), ids.original),
    await f.service.cleanPage(principal(), ids.version, 1),
  ]) {
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("Vary"), "Cookie");
    assert.equal(response.headers.get("Location"), null);
    assert.equal(response.headers.get("Content-Location"), null);
  }
  assert.deepEqual(f.stored, before);
  assert.deepEqual(
    (await f.service.initialQuestions(principal(), ids.version)).questions[0]
      .sources,
    [{ page: 1, excerptHash: f.excerptHash }],
  );
});

test("existing audited body reader remains separate from personal preview selection", async () => {
  const f = await setup();
  const descriptor = await f.service.personalOriginal(
    principal(ids.stranger, { role: "administrator" }),
    ids.version,
  );
  assert.equal(descriptor, null);
  const target = await f.service.bodyReader.describe(
    "material_original",
    ids.original,
    null,
  );
  assert.equal(target.ownerId, ids.owner);
  const response = await f.service.bodyReader.read(target);
  assert.equal(
    await response.text(),
    new TextDecoder().decode(f.originalBytes),
  );
  f.original.revision = "changed-after-audit";
  await assert.rejects(
    f.service.bodyReader.read(target),
    code("REVISION_CONFLICT"),
  );
});
