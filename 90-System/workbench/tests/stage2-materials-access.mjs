// Synthetic read and sanitization boundaries; not live storage/D1 validation.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  ids,
  principal,
  loadMaterialModules,
  requireFromApp,
} from "./stage2-materials-helper.mjs";

const m = await loadMaterialModules();
after(m.cleanup);
const {
  MaterialService,
  questionEvidenceVerifier,
  selectVerifiedInitialQuestions,
} = m.service;
const { validateCleanManifest, cleanIsolatedPages } = m.cleaning;
const code = (value) => (error) => error.code === value;
async function setup(options = {}) {
  const f = await fixture(m.primitives);
  const questionEvidence = questionEvidenceVerifier(async () => ({
    materialVersionId: ids.version,
    manifestRevision: "revision-1",
    questionSetSha256: f.questionSetSha256,
    pages: [
      {
        materialVersionId: ids.version,
        manifestRevision: "revision-1",
        page: 1,
        cleanPageSha256: f.cleanHash,
        excerptHashes: [f.excerptHash],
      },
    ],
  }));
  return {
    ...f,
    service: new MaterialService(f.repository, f.storage, {
      questionEvidence,
      auditOwner: async () => ids.owner,
      ...options,
    }),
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
      f.service.eligibility(actor, ids.version),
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

test("eligibility binds owner, exact version, hash, length, committed receipt and original", async () => {
  const f = await setup();
  const eligible = await f.service.eligibility(principal(), ids.version);
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.reason, "verified_upload");
  assert.deepEqual(eligible.availablePages, [1]);
  assert.equal(eligible.initialQuestions, "ready");
  assert.deepEqual(f.calls.receiptLookups, [[ids.owner, ids.version]]);
  assert.deepEqual(f.calls.storageReads, []);
  const stranger = await f.service.eligibility(
    principal(ids.stranger),
    ids.version,
  );
  assert.equal(stranger.eligible, false);
  assert.equal(stranger.receiptId, null);
  assert.deepEqual(stranger.availablePages, []);
});

test("client claims, near-match and old-version receipts do not grant sharing", async () => {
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
    const result = await f.service.eligibility(principal(), ids.version);
    assert.equal(result.eligible, false, JSON.stringify(change));
    await assert.rejects(
      f.service.cleanPage(principal(), ids.version, 1),
      code("UPLOAD_REQUIRED"),
    );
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
      (await f.service.eligibility(principal(), ids.version)).eligible,
      false,
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("verified clean page reads its bound hash; blocked/missing page never falls back to original", async () => {
  const f = await setup();
  assert.equal(
    await (await f.service.cleanPage(principal(), ids.version, 1)).text(),
    new TextDecoder().decode(f.cleanBytes),
  );
  assert.deepEqual(f.calls.storageReads, [f.cleanRef]);
  await assert.rejects(
    f.service.cleanPage(principal(), ids.version, 2),
    code("UNAVAILABLE"),
  );
  f.storageValues.delete(f.cleanRef);
  await assert.rejects(
    f.service.cleanPage(principal(), ids.version, 1),
    code("UNAVAILABLE"),
  );
  assert.equal(
    f.calls.storageReads.includes(f.original.original.privateStorageKey),
    false,
  );
  for (const page of [0, 3, 1.5, "1"])
    await assert.rejects(
      f.service.cleanPage(principal(), ids.version, page),
      code("INVALID_INPUT"),
    );
});

test("cross-version, private-key and tampered clean references are rejected", async () => {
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
    (f) => {
      f.storageValues.set(f.cleanRef, f.originalBytes);
    },
  ]) {
    const f = await setup();
    change(f);
    await assert.rejects(
      f.service.cleanPage(principal(), ids.version, 1),
      code("UNAVAILABLE"),
    );
    assert.equal(
      f.calls.storageReads.includes(f.original.original.privateStorageKey),
      false,
    );
  }
});

test("stale/mismatched manifest and malformed page state fail before body read", async () => {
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
    await assert.rejects(
      f.service.cleanPage(principal(), ids.version, 1),
      code("UNAVAILABLE"),
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("initial questions fail closed without evidence verifier and never include personal fields", async () => {
  const f = await setup({ questionEvidence: undefined });
  assert.equal(
    await f.service.initialQuestions(principal(), ids.version),
    null,
  );
  assert.equal(
    (await f.service.eligibility(principal(), ids.version)).initialQuestions,
    "unavailable",
  );
  for (const field of ["answer", "score", "mastery", "task", "nextPrompt"]) {
    const f = await setup();
    f.initial.questions[0][field] = "PRIVATE_SYNTHETIC_VALUE";
    assert.equal(
      await f.service.initialQuestions(principal(), ids.version),
      null,
    );
  }
});

test("initial source requires current verified page and trusted excerpt hash", async () => {
  for (const change of [
    (f) => {
      f.initial.questions[0].sources[0].page = 2;
    },
    (f) => {
      f.initial.questions[0].sources[0].excerptHash = "0".repeat(64);
    },
    (f) => {
      f.initial.materialVersionId = ids.otherVersion;
    },
    (f) => {
      f.initial.questions.push(structuredClone(f.initial.questions[0]));
    },
  ]) {
    const f = await setup();
    change(f);
    assert.equal(
      await f.service.initialQuestions(principal(), ids.version),
      null,
    );
  }
  const f = await setup();
  await assert.rejects(
    f.service.initialQuestions(principal(ids.stranger), ids.version),
    code("UPLOAD_REQUIRED"),
  );
});

test("existing verified initial questions take priority over generated candidates", async () => {
  const f = await setup();
  const generated = {
    ...f.initial,
    setId: ids.otherVersion,
    provenance: "generated_verified",
  };
  const approvedHashes = [
    f.questionSetSha256,
    await m.primitives.requestHash(generated),
  ];
  const verifier = {
    async verify(_version, _manifest, set) {
      return approvedHashes.includes(await m.primitives.requestHash(set));
    },
  };
  const selected = await selectVerifiedInitialQuestions(
    [generated, f.initial],
    f.version,
    f.manifest,
    verifier,
  );
  assert.equal(selected.setId, f.initial.setId);
  assert.equal(selected.provenance, "existing_verified");
});

test("question verifier rejects stale version/revision, duplicate page proofs and unavailable trust store", async () => {
  const f = await setup();
  const good = {
    materialVersionId: ids.version,
    manifestRevision: f.manifest.revision,
    page: 1,
    cleanPageSha256: f.cleanHash,
    excerptHashes: [f.excerptHash],
  };
  for (const entries of [
    [{ ...good, manifestRevision: "stale" }],
    [{ ...good, materialVersionId: ids.otherVersion }],
    [good, good],
    [{ ...good, page: 2 }],
    [{ ...good, cleanPageSha256: "0".repeat(64) }],
  ]) {
    assert.equal(
      await questionEvidenceVerifier(async () => ({
        materialVersionId: ids.version,
        manifestRevision: f.manifest.revision,
        questionSetSha256: f.questionSetSha256,
        pages: entries,
      })).verify(f.version, f.manifest, f.initial),
      false,
    );
  }
  assert.equal(
    await questionEvidenceVerifier(async () => {
      throw new Error("DATABASE_UNAVAILABLE");
    }).verify(f.version, f.manifest, f.initial),
    false,
  );
});

test("approved initial-set hash binds prompt, identity, revision and provenance", async () => {
  for (const mutate of [
    (f) => {
      f.initial.questions[0].prompt = "PRIVATE_ANSWER_OR_DIFFERENT_QUESTION";
    },
    (f) => {
      f.initial.setId = ids.otherVersion;
    },
    (f) => {
      f.initial.revision = "unapproved-revision";
    },
    (f) => {
      f.initial.provenance = "generated_verified";
    },
  ]) {
    const f = await setup();
    mutate(f);
    assert.equal(
      await f.service.initialQuestions(principal(), ids.version),
      null,
    );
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

test("audited clean-page metadata requires explicit trusted owner and verified page", async () => {
  const f = await setup();
  const target = await f.service.bodyReader.describe(
    "material_clean_page",
    ids.version,
    1,
  );
  assert.deepEqual(target, {
    kind: "material_clean_page",
    resourceId: ids.version,
    ownerId: ids.owner,
    revision: "revision-1",
    page: 1,
  });
  assert.deepEqual(f.calls.storageReads, []);
  assert.equal(
    await (await f.service.bodyReader.read(target)).text(),
    new TextDecoder().decode(f.cleanBytes),
  );
  const absent = await setup({ auditOwner: undefined });
  assert.equal(
    await absent.service.bodyReader.describe(
      "material_clean_page",
      ids.version,
      1,
    ),
    null,
  );
  await assert.rejects(
    f.service.bodyReader.describe("material_clean_page", ids.version, 2),
    code("UNAVAILABLE"),
  );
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

test("canonical hash is unavailable until every cleaned page is verified", async () => {
  const f = await setup();
  f.version.canonicalSha256 = f.cleanHash;
  await assert.rejects(
    f.service.eligibility(principal(), ids.version),
    code("UNAVAILABLE"),
  );
  assert.deepEqual(f.calls.storageReads, []);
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

test("synthetic flattened 0-annotation pages block when independent base is absent", async () => {
  const f = await setup();
  const result = await cleanIsolatedPages(
    f.version,
    [1, 2].map((page) => ({
      page,
      sourceDocumentSha256: f.version.serverSha256,
      bytes: f.originalBytes,
      annotationCount: 0,
      flattenedNotesPossible: true,
    })),
    {
      async resolveBase() {
        return null;
      },
      async verify() {
        throw new Error("MUST_NOT_CALL");
      },
    },
  );
  assert.equal(result.manifest.state, "failed");
  assert.deepEqual(
    result.manifest.pages.map((page) => page.state),
    ["blocked", "blocked"],
  );
  assert.deepEqual(result.artifacts, []);
  assert.equal(
    JSON.stringify(result).includes("SYNTHETIC_ORIGINAL_PRIVATE_NOTES"),
    false,
  );
});

test("cleaner only emits independent base with exact proof and blocks uncertain remainder", async () => {
  const f = await setup();
  const originals = [1, 2].map((page) => ({
    page,
    sourceDocumentSha256: f.version.serverSha256,
    bytes: f.originalBytes,
    annotationCount: 0,
    flattenedNotesPossible: true,
  }));
  const adapter = {
    async resolveBase({ page }) {
      return page === 1
        ? {
            materialVersionId: ids.version,
            revision: f.version.revision,
            page,
            provenance: "independent_source",
            bytes: f.cleanBytes,
          }
        : null;
    },
    async verify({ original, base }) {
      return {
        materialVersionId: ids.version,
        revision: f.version.revision,
        page: original.page,
        sourceDocumentSha256: f.version.serverSha256,
        originalPageSha256: await m.primitives.bytesHash(original.bytes),
        cleanPageSha256: await m.primitives.bytesHash(base.bytes),
        bodyPreserved: true,
        privateNotesRemoved: true,
      };
    },
  };
  const result = await cleanIsolatedPages(f.version, originals, adapter);
  assert.equal(result.manifest.state, "partial");
  assert.deepEqual(
    result.manifest.pages.map((page) => page.state),
    ["verified", "blocked"],
  );
  assert.equal(result.artifacts[0].cleanRef, f.cleanRef);
  assert.deepEqual(result.artifacts[0].bytes, f.cleanBytes);
  assert.notEqual(result.artifacts[0].bytes, f.cleanBytes);
  assert.deepEqual(
    validateCleanManifest(result.manifest, f.version),
    result.manifest,
  );
});

test("missing or mismatched sanitization proof cannot publish private source", async () => {
  for (const proofChange of [
    null,
    { privateNotesRemoved: false },
    { bodyPreserved: false },
    { sourceDocumentSha256: "0".repeat(64) },
    { originalPageSha256: "0".repeat(64) },
    { cleanPageSha256: "0".repeat(64) },
    { revision: "stale" },
    { page: 2 },
    { answer: "PRIVATE" },
  ]) {
    const f = await setup();
    const version = { ...f.version, pageCount: 1 };
    const result = await cleanIsolatedPages(
      version,
      [
        {
          page: 1,
          sourceDocumentSha256: f.version.serverSha256,
          bytes: f.originalBytes,
          annotationCount: 0,
          flattenedNotesPossible: true,
        },
      ],
      {
        async resolveBase() {
          return {
            materialVersionId: ids.version,
            revision: f.version.revision,
            page: 1,
            provenance: "independent_source",
            bytes: f.cleanBytes,
          };
        },
        async verify() {
          return proofChange === null
            ? null
            : {
                materialVersionId: ids.version,
                revision: f.version.revision,
                page: 1,
                sourceDocumentSha256: f.version.serverSha256,
                originalPageSha256: await m.primitives.bytesHash(
                  f.originalBytes,
                ),
                cleanPageSha256: await m.primitives.bytesHash(f.cleanBytes),
                bodyPreserved: true,
                privateNotesRemoved: true,
                ...proofChange,
              };
        },
      },
    );
    assert.equal(result.manifest.pages[0].state, "blocked");
    assert.equal(result.manifest.pages[0].cleanRef, null);
    assert.deepEqual(result.artifacts, []);
  }
});

test("sanitization adapter failure is isolated to its page and exposes only stable reason", async () => {
  const f = await setup();
  const result = await cleanIsolatedPages(
    { ...f.version, pageCount: 1 },
    [
      {
        page: 1,
        sourceDocumentSha256: f.version.serverSha256,
        bytes: f.originalBytes,
        annotationCount: 0,
        flattenedNotesPossible: true,
      },
    ],
    {
      async resolveBase() {
        throw new Error("PRIVATE_STORAGE_KEY_AND_NOTE");
      },
      async verify() {
        return null;
      },
    },
  );
  assert.equal(result.manifest.pages[0].state, "failed");
  assert.equal(result.manifest.pages[0].reason, "CLEANING_UNAVAILABLE");
  assert.equal(
    JSON.stringify(result).includes("PRIVATE_STORAGE_KEY_AND_NOTE"),
    false,
  );
});

test("cleaner rejects wrong original document and bounded batch overflow before adapter work", async () => {
  const f = await setup();
  let calls = 0;
  const adapter = {
    async resolveBase() {
      calls++;
      return null;
    },
    async verify() {
      return null;
    },
  };
  await assert.rejects(
    cleanIsolatedPages(
      { ...f.version, pageCount: 1 },
      [
        {
          page: 1,
          sourceDocumentSha256: "0".repeat(64),
          bytes: f.originalBytes,
          annotationCount: 0,
          flattenedNotesPossible: true,
        },
      ],
      adapter,
    ),
    code("INVALID_INPUT"),
  );
  const bytes = new Uint8Array(14 * 1024 * 1024);
  await assert.rejects(
    cleanIsolatedPages(
      { ...f.version, pageCount: 3 },
      [1, 2, 3].map((page) => ({
        page,
        sourceDocumentSha256: f.version.serverSha256,
        bytes,
        annotationCount: 0,
        flattenedNotesPossible: true,
      })),
      adapter,
    ),
    code("INVALID_INPUT"),
  );
  assert.equal(calls, 0);
});

test("contributor badge is golden, escaped and tied to stable account UUID", () => {
  const { createElement } = requireFromApp("react");
  const { renderToStaticMarkup } = requireFromApp("react-dom/server");
  const render = (contributor) =>
    renderToStaticMarkup(
      createElement(m.badge.ContributorBadge, { contributor }),
    );
  const html = render({
    accountId: ids.owner,
    displayName: '<script>alert("synthetic")</script>',
  });
  assert.match(
    html,
    /data-contributor-account-id="11111111-1111-4111-8111-111111111111"/,
  );
  assert.match(html, /bg-amber-100/);
  assert.match(html, /&lt;script&gt;/);
  assert.equal(html.includes("<script>"), false);
  assert.equal(render(null), "");
  assert.equal(render({ accountId: ids.owner, displayName: "" }), "");
  assert.equal(render({ accountId: "admin", displayName: "Unknown" }), "");
});
