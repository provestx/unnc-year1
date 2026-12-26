// Personal originals and legacy immutable manifest integrity. Shared-source
// generation/proof selection is retired; private-source integration is covered
// by personal-materials.mjs and learning-source-snapshot.mjs.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  ids,
  principal,
  loadMaterialModules,
} from "./stage2-materials-helper.mjs";
const m = await loadMaterialModules();
after(m.cleanup);
const code = (value) => (error) => error.code === value;
async function setup() {
  const f = await fixture(m.primitives);
  return {
    ...f,
    service: new m.service.MaterialService(f.repository, f.storage),
  };
}

test("only trusted UUID accounts reach repository and storage", async () => {
  for (const actor of [
    { kind: "preview", accountId: null, dataOwner: null, capabilities: [] },
    {
      kind: "legacy_admin",
      accountId: null,
      dataOwner: "legacy:admin",
      capabilities: [],
    },
    principal(ids.owner, { dataOwner: ids.stranger }),
    principal("claimed-owner"),
  ]) {
    const f = await setup();
    await assert.rejects(
      f.service.personalOriginal(actor, ids.version),
      code("FORBIDDEN"),
    );
    await assert.rejects(
      f.service.original(actor, ids.original),
      code("FORBIDDEN"),
    );
    assert.deepEqual(f.calls.metadataReads, []);
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("original is private to its owner; administrator cannot bypass audited route", async () => {
  const f = await setup();
  await assert.rejects(
    f.service.original(
      principal(ids.stranger, {
        role: "administrator",
        capabilities: ["business:body:read"],
      }),
      ids.original,
    ),
    code("NOT_FOUND"),
  );
  assert.deepEqual(f.calls.storageReads, []);
  const response = await f.service.original(principal(), ids.original);
  assert.equal(
    await response.text(),
    new TextDecoder().decode(f.originalBytes),
  );
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Vary"), "Cookie");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(
    response.headers.get("Content-Security-Policy"),
    "sandbox; default-src 'none'",
  );
});

test("client claims and mismatched legacy receipts do not authorize a personal descriptor", async () => {
  for (const change of [
    { accountId: ids.stranger },
    { materialVersionId: ids.otherVersion },
    { serverSha256: "0".repeat(64) },
    { byteLength: 1 },
    { materialVersionId: null, committedAt: null },
    { committedAt: null },
    { verifiedAt: "2026-10-12T02:00:00Z" },
    { revokedAt: "2026-10-12T01:02:00Z" },
    { similarVersionId: ids.version },
  ]) {
    const f = await setup();
    Object.assign(f.receipt, change);
    const result = await f.service.personalOriginal(principal(), ids.version);
    assert.equal(result, null, JSON.stringify(change));
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("receipts cannot reference another owner's private original or a mismatched intake", async () => {
  for (const change of [
    (f) => {
      f.original.original.ownerId = ids.stranger;
    },
    (f) => {
      f.original.intakeId = ids.otherVersion;
    },
    (f) => {
      f.original.original.serverSha256 = "0".repeat(64);
    },
    (f) => {
      f.original.mediaType = "image/png";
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

test("historical clean references still validate independently of personal descriptors", async () => {
  for (const change of [
    (f) => {
      f.manifest.pages[0].cleanRef = f.cleanRef.replace(
        ids.version,
        ids.otherVersion,
      );
    },
    (f) => {
      f.manifest.pages[0].cleanRef = f.original.original.privateStorageKey;
    },
  ]) {
    const f = await setup();
    change(f);
    assert.throws(() =>
      m.cleaning.validateCleanManifest(f.manifest, f.version),
    );
    assert.equal(
      (await f.service.personalOriginal(principal(), ids.version)).originalId,
      ids.original,
    );
    assert.equal(
      f.calls.storageReads.includes(f.original.original.privateStorageKey),
      false,
    );
  }
});

test("historical manifest validation remains separate from personal original access", async () => {
  for (const change of [
    { revision: "stale-revision" },
    { materialVersionId: ids.otherVersion },
    { state: "ready" },
    {
      pages: [
        {
          page: 1,
          state: "blocked",
          cleanRef: "private/key",
          reason: "BLOCKED",
        },
        { page: 2, state: "blocked", cleanRef: null, reason: "BLOCKED" },
      ],
    },
    { pages: [{ page: 1, state: "verified", cleanRef: "key", reason: null }] },
    {
      pages: [
        { page: 2, state: "verified", cleanRef: "key", reason: null },
        { page: 1, state: "blocked", cleanRef: null, reason: "BLOCKED" },
      ],
    },
    { ownerId: ids.owner },
  ]) {
    const f = await setup();
    Object.assign(f.manifest, change);
    assert.throws(() =>
      m.cleaning.validateCleanManifest(f.manifest, f.version),
    );
    assert.equal(
      (await f.service.personalOriginal(principal(), ids.version)).originalId,
      ids.original,
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("audit describe is metadata only; exact target revision and owner are checked again", async () => {
  const f = await setup();
  const target = await f.service.bodyReader.describe(
    "material_original",
    ids.original,
    null,
  );
  assert.deepEqual(target, {
    kind: "material_original",
    resourceId: ids.original,
    ownerId: ids.owner,
    revision: "original-revision-1",
    page: null,
  });
  assert.deepEqual(f.calls.storageReads, []);
  assert.equal(
    await f.service.bodyReader.describe("task_body", ids.original, null),
    null,
  );
  assert.equal(
    await f.service.bodyReader.describe("material_original", ids.original, 1),
    null,
  );
  for (const change of [
    { ownerId: ids.stranger },
    { revision: "stale" },
    { page: 1 },
  ]) {
    await assert.rejects(
      f.service.bodyReader.read({ ...target, ...change }),
      code("REVISION_CONFLICT"),
    );
  }
  f.original.revision = "original-revision-2";
  await assert.rejects(
    f.service.bodyReader.read(target),
    code("REVISION_CONFLICT"),
  );
  assert.deepEqual(f.calls.storageReads, []);
});

test("changed original bytes are not returned under previously verified hash", async () => {
  const f = await setup();
  f.storageValues.set(f.original.original.privateStorageKey, f.cleanBytes);
  await assert.rejects(
    f.service.original(principal(), ids.original),
    code("UNAVAILABLE"),
  );
});

test("awaited storage cannot swap repository owner/revision/hash after authorization", async () => {
  const f = await setup();
  let enter;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  let release;
  f.storage.get = async () => {
    enter();
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const reading = f.service.original(principal(), ids.original);
  await entered;
  f.original.original.ownerId = ids.stranger;
  f.original.original.serverSha256 = f.cleanHash;
  f.original.revision = "changed-revision";
  release(f.cleanBytes);
  await assert.rejects(reading, code("UNAVAILABLE"));
});

test("response uses the exact checked byte snapshot despite mutation during digest await", async () => {
  const f = await setup();
  const expected = new TextDecoder().decode(f.originalBytes);
  const digest = crypto.subtle.digest;
  crypto.subtle.digest = async function (...args) {
    const result = await digest.apply(this, args);
    f.originalBytes.fill(88);
    return result;
  };
  try {
    assert.equal(
      await (await f.service.original(principal(), ids.original)).text(),
      expected,
    );
  } finally {
    crypto.subtle.digest = digest;
  }
});

test("personal originals remain available without retired clean-page eligibility", async () => {
  const f = await setup();
  f.version.canonicalSha256 = f.cleanHash;
  f.repository.version = async () => ({
    version: f.version,
    manifest: null,
    initial: null,
  });
  assert.equal(
    (await f.service.personalOriginal(principal(), ids.version)).originalId,
    ids.original,
  );
  assert.deepEqual(f.calls.storageReads, []);
});

test("personal descriptor still requires valid original version identity and resource bounds", async () => {
  for (const change of [
    { materialVersionId: ids.otherVersion },
    { serverSha256: "invalid" },
    { byteLength: 0 },
    { byteLength: 100_000_001 },
    { pageCount: 2001 },
  ]) {
    const f = await setup();
    Object.assign(f.version, change);
    await assert.rejects(
      f.service.personalOriginal(principal(), ids.version),
      code("UNAVAILABLE"),
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("preview accepts matching large receipts through 100 MB without fetching the file", async () => {
  for (const size of [20 * 1024 * 1024 + 1, 100_000_000]) {
    const f = await setup();
    f.version.byteLength = size;
    assert.equal(
      await f.service.personalOriginal(principal(), ids.version),
      null,
    );
    f.receipt.byteLength = size;
    assert.equal(
      (await f.service.personalOriginal(principal(), ids.version)).originalId,
      ids.original,
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("course list contains only unique strict metadata", async () => {
  const f = await setup();
  const courses = await f.service.listCourses(principal());
  assert.equal(courses[0].courseId, ids.course);
  f.repository.courses = async () => [
    courses[0],
    { ...courses[0], academicYear: "2027-2028" },
  ];
  await assert.rejects(f.service.listCourses(principal()), code("UNAVAILABLE"));
  f.repository.courses = async () => [
    { ...courses[0], answer: "PRIVATE_VALUE" },
  ];
  await assert.rejects(f.service.listCourses(principal()), code("UNAVAILABLE"));
  assert.deepEqual(f.calls.storageReads, []);
});

test("retired public shared-source methods are absent", async () => {
  const f = await setup();
  for (const method of ["eligibility", "cleanPage", "initialQuestions"])
    assert.equal(method in f.service, false);
});

test("retired clean objects never become a personal preview source", async () => {
  const f = await setup();
  f.storageValues.set(f.cleanRef, f.originalBytes);
  assert.equal(
    (await f.service.personalOriginal(principal(), ids.version)).originalId,
    ids.original,
  );
  assert.deepEqual(f.calls.storageReads, []);
});
