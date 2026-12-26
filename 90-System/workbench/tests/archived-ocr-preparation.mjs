import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  fixtureSchema,
  sqliteD1,
  principal,
  course,
  aliceId,
  bobId,
} from "./stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-preparation-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/learning/ocr-preparation.ts"; export * from "./cloud/learning/ocr-model-source.ts"; export * from "./cloud/learning/ocr-revision.ts"; export * from "./cloud/learning/ocr-runner.ts"; export * from "./cloud/learning/private-source.ts"; export * from "./cloud/learning/commit-guard.ts"; export * from "./cloud/learning/source.ts"; export {draftValidator} from "./lib/intake/validation.ts"; export {ModelNotSentError} from "./lib/intake/errors.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "service.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  ArchivedOcrPreparation,
  resolveArchivedOcrModelSource,
  D1OcrRevisionStore,
  ArchivedOcrRunner,
  draftValidator,
  ModelNotSentError,
  readPrivateOriginalSnapshot,
  privateOriginalQuestionSet,
  privateOcrQuestionSet,
  createD1PrivateLearningSource,
  createD1LearningCommitGuard,
  resolveLearningSource,
} = await import(pathToFileURL(path.join(temp, "service.mjs")));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
    "base64",
  ),
);
async function fixture(
  checks = [],
  pageCount = 2,
  largeUploads = false,
  suppliedOriginal = null,
) {
  const db = sqliteD1();
  db.db.exec(fixtureSchema);
  db.db.exec("DROP TABLE material_ocr_artifacts");
  db.db.exec(
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT,role TEXT); CREATE TABLE account_profiles(user_id TEXT,display_username TEXT); CREATE TABLE account_grant_state(user_id TEXT,revision TEXT); CREATE TABLE account_capability_grants(user_id TEXT,capability TEXT,revision TEXT,revoked_at TEXT); CREATE TABLE platform_owner(singleton INTEGER,user_id TEXT,revision TEXT); CREATE TABLE material_lifecycle(owner_id TEXT,version_id TEXT,state TEXT,revision TEXT); CREATE TABLE material_display_names(owner_id TEXT,version_id TEXT,display_name TEXT);",
  );
  db.db.exec(
    "CREATE UNIQUE INDEX source_original_key ON material_originals(original_id,owner_id,intake_id); CREATE UNIQUE INDEX source_receipt_key ON material_upload_receipts(receipt_id,owner_id,version_id);",
  );
  db.db
    .prepare("INSERT INTO auth_users VALUES(?,?,?)")
    .run(aliceId, "alice1", "user");
  db.db.exec(
    fs.readFileSync(
      path.join(
        app,
        "cloud/migrations/stage3-drafts/0023-archived-ocr-revisions.sql",
      ),
      "utf8",
    ),
  );
  const originalBytes =
    suppliedOriginal ?? new TextEncoder().encode("synthetic PDF");
  const hash = Buffer.from(
    await crypto.subtle.digest("SHA-256", originalBytes),
  ).toString("hex");
  const stamp = "2026-10-12T12:00:00.000Z",
    versionId = id(1),
    originalId = id(2),
    intakeId = id(3),
    receiptId = id(4),
    revision = id(5);
  const original = {
    original: {
      originalId,
      ownerId: aliceId,
      serverSha256: hash,
      privateStorageKey: `original/${aliceId}/${originalId}`,
    },
    intakeId,
    mediaType: "application/pdf",
    revision,
  };
  const receipt = {
    receiptId,
    intakeId,
    accountId: aliceId,
    serverSha256: hash,
    byteLength: originalBytes.length,
    originalId,
    verifiedAt: stamp,
    materialVersionId: versionId,
    committedAt: stamp,
    revokedAt: null,
  };
  const version = {
    materialId: id(6),
    materialVersionId: versionId,
    courseId: course.courseId,
    serverSha256: hash,
    canonicalSha256: null,
    byteLength: originalBytes.length,
    mediaType: "application/pdf",
    sourceUnit: "page",
    pageCount,
    revision,
  };
  const statusReceipt = { ...receipt };
  delete statusReceipt.revokedAt;
  const status = {
    contractVersion: "unnc-stage2-v1",
    intakeId,
    revision,
    state: "committed",
    attempt: 0,
    receipt: statusReceipt,
    document: {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: pageCount,
    },
    draft: null,
    failure: null,
    retentionUntil: "2027-01-01T00:00:00.000Z",
  };
  const record = {
    ownerId: aliceId,
    original: original.original,
    filename: "scan.pdf",
    ...(suppliedOriginal ? { uploadedAt: stamp } : {}),
    byteLength: originalBytes.length,
    pages: Array.from({ length: pageCount }, (_, index) => ({
      page: index + 1,
      text: "",
    })),
    parsedRevision: revision,
    status,
    draft: null,
    workDeadline: null,
  };
  db.db
    .prepare("INSERT INTO course_catalog VALUES(?,?)")
    .run(course.courseId, JSON.stringify(course));
  db.db
    .prepare("INSERT INTO material_versions VALUES(?,?,?,?,?,?)")
    .run(
      versionId,
      version.materialId,
      course.courseId,
      hash,
      revision,
      JSON.stringify({ version }),
    );
  db.db
    .prepare("INSERT INTO material_originals VALUES(?,?,?,?,?)")
    .run(originalId, aliceId, intakeId, revision, JSON.stringify(original));
  db.db
    .prepare("INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,?,?,?)")
    .run(
      receiptId,
      aliceId,
      intakeId,
      originalId,
      versionId,
      stamp,
      null,
      JSON.stringify(receipt),
    );
  db.db
    .prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?,?)")
    .run(
      intakeId,
      aliceId,
      "committed",
      revision,
      0,
      status.retentionUntil,
      JSON.stringify(record),
      null,
    );
  const objects = new Map([
    [original.original.privateStorageKey, originalBytes],
  ]);
  let fail = false,
    afterPut = null;
  const storage = {
    async get(key) {
      return objects.get(key) ?? null;
    },
    async put(key, value) {
      if (fail) {
        fail = false;
        throw Error("lost write");
      }
      objects.set(key, Uint8Array.from(value));
      afterPut?.();
    },
    async remove() {
      throw Error("unexpected remove");
    },
  };
  const largeOriginalStorage = suppliedOriginal
    ? {
        async verifyOriginal(value) {
          const actual = objects.get(
            `original/${value.ownerId}/${value.originalId}`,
          );
          if (!actual || actual.length !== value.byteLength) return null;
          const digest = Buffer.from(
            await crypto.subtle.digest("SHA-256", actual),
          ).toString("hex");
          return digest === value.serverSha256 ? {} : null;
        },
      }
    : undefined;
  const service = new ArchivedOcrPreparation({
    db,
    storage,
    largeUploads,
    largeOriginalStorage,
    identityChecks: async () => checks,
    now: () => new Date(stamp),
  });
  return {
    db,
    objects,
    service,
    storage,
    largeOriginalStorage,
    versionId,
    intakeId,
    failNext: () => {
      fail = true;
    },
    afterPut: (callback) => {
      afterPut = callback;
    },
  };
}

test("a separately stored original near 20 MiB leaves a full budget for valid archived pages", async () => {
  const f = await fixture(
    [],
    2,
    false,
    new Uint8Array(20 * 1024 * 1024 - 1).fill(31),
  );
  try {
    const start = await f.service.start(principal(), f.versionId, id(10));
    await f.service.stagePage(principal(), start.revisionId, 1, png);
    const queued = await f.service.stagePage(
      principal(),
      start.revisionId,
      2,
      png,
    );
    assert.equal(queued.state, "queued");
    assert.equal(queued.checkpoint.plan.batches[0].images.length, 2);
  } finally {
    f.db.db.close();
  }
});
test("large archived scan stages ordered pages within the existing daily upload quota", async () => {
  const f = await fixture(
    [],
    2,
    true,
    new Uint8Array(21 * 1024 * 1024).fill(31),
  );
  try {
    f.db.db.exec(
      fs.readFileSync(
        path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
        "utf8",
      ),
    );
    const start = await f.service.start(principal(), f.versionId, id(10));
    const otherOperation = crypto.randomUUID(),
      otherRevision = crypto.randomUUID(),
      hash = "a".repeat(64);
    const reserved = {
      ownerId: aliceId,
      operationId: otherOperation,
      requestHash: hash,
      revision: otherRevision,
      state: "uploading",
      createdAt: "2026-10-12T10:00:00.000Z",
      byteLength: 100 * 1024 * 1024 - 21 * 1024 * 1024,
    };
    f.db.db
      .prepare(
        "INSERT INTO material_large_upload_operations(owner_id,operation_id,request_hash,revision,state,payload) VALUES(?,?,?,?,?,?)",
      )
      .run(
        aliceId,
        otherOperation,
        hash,
        otherRevision,
        reserved.state,
        JSON.stringify(reserved),
      );
    const first = await f.service.stagePage(
      principal(),
      start.revisionId,
      1,
      png,
    );
    assert.equal(
      (await f.service.stagePage(principal(), start.revisionId, 1, png))
        .rowRevision,
      first.rowRevision,
    );
    const second = await f.service.stagePage(
      principal(),
      start.revisionId,
      2,
      png,
    );
    assert.equal(second.state, "queued");
    await assert.rejects(
      f.service.stagePage(principal(bobId), start.revisionId, 1, png),
    );
    const captures = new Map();
    const provider = {
      provider: "openai",
      mode: "synthetic",
      async classify(input) {
        const pages = input.extractedPages.map(({ page }) => ({
          page,
          unit: "page",
          text: `Synthetic scan page ${page}.`,
        }));
        const result = {
          visualPages: pages,
          draft: {
            schemaVersion: "unnc-stage2-v1",
            classification: {
              courseId: null,
              academicYear: null,
              term: null,
              officialWeek: null,
              materialType: "lecture",
              title: "Synthetic",
              confidence: "low",
              evidence: [],
            },
            tasks: [],
            warnings: [],
            recallQuestions: [
              {
                prompt: "Explain the synthetic page.",
                sources: [{ page: 1, unit: "page", excerpt: pages[0].text }],
              },
            ],
          },
        };
        captures.set(input.operationId, result);
        return result;
      },
    };
    const runner = new ArchivedOcrRunner({
      db: f.db,
      storage: f.storage,
      largeOriginalStorage: f.largeOriginalStorage,
      provider,
      validator: draftValidator,
      identityChecks: async () => [],
      now: () => new Date("2026-10-12T12:00:00Z"),
      recoverCapture: async (_provider, input) =>
        captures.get(input.operationId),
    });
    assert.equal(
      (await runner.step(principal(), start.revisionId)).state,
      "queued",
    );
    const complete = await runner.step(principal(), start.revisionId);
    assert.equal(complete.state, "complete");
    assert.equal(
      complete.checkpoint.result.pages[1].text,
      "Synthetic scan page 2.",
    );
  } finally {
    f.db.db.close();
  }
});

test("archived OCR screenshot staging keeps existing large-upload reservations", async () => {
  const f = await fixture([], 2, true);
  f.db.db.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
      "utf8",
    ),
  );
  const operationId = crypto.randomUUID(),
    revision = crypto.randomUUID(),
    hash = "a".repeat(64);
  const payload = {
    ownerId: aliceId,
    operationId,
    requestHash: hash,
    revision,
    state: "uploading",
    createdAt: "2026-10-12T10:00:00.000Z",
    byteLength: 104_857_600,
  };
  f.db.db
    .prepare(
      "INSERT INTO material_large_upload_operations(owner_id,operation_id,request_hash,revision,state,payload) VALUES(?,?,?,?,?,?)",
    )
    .run(
      aliceId,
      operationId,
      hash,
      revision,
      payload.state,
      JSON.stringify(payload),
    );
  const start = await f.service.start(principal(), f.versionId, id(10));
  await f.service.stagePage(principal(), start.revisionId, 1, png);
  assert.equal(
    f.db.db.prepare("SELECT count(*) AS n FROM material_ocr_artifacts").get().n,
    1,
  );
  assert.equal(
    f.db.db
      .prepare(
        "SELECT count(*) AS n FROM material_large_upload_operations WHERE operation_id=?",
      )
      .get(operationId).n,
    1,
  );
  f.db.db.close();
});

test("prepares archived screenshots durably and retries the same page after a lost write", async () => {
  const f = await fixture();
  const start = await f.service.start(principal(), f.versionId, id(10));
  await assert.rejects(
    f.service.stagePage(
      { ...principal(), grantRevision: "grant-v2" },
      start.revisionId,
      1,
      png,
    ),
  );
  assert.equal(
    (await f.service.start(principal(), f.versionId, id(10))).revisionId,
    start.revisionId,
  );
  f.failNext();
  await assert.rejects(
    f.service.stagePage(principal(), start.revisionId, 1, png),
  );
  assert.equal(
    f.db.db.prepare("SELECT state FROM material_ocr_artifacts").get().state,
    "pending",
  );
  const first = await f.service.stagePage(
    principal(),
    start.revisionId,
    1,
    png,
  );
  assert.equal(first.state, "preparing");
  assert.deepEqual(
    await f.service.stagePage(principal(), start.revisionId, 1, png),
    first,
  );
  await assert.rejects(
    f.service.stagePage(principal(bobId), start.revisionId, 2, png),
  );
  const complete = await f.service.stagePage(
    principal(),
    start.revisionId,
    2,
    png,
  );
  assert.equal(complete.state, "queued");
  assert.deepEqual(
    complete.checkpoint.plan.batches.map((x) => x.images.length),
    [2],
  );
  assert.equal(
    f.db.db
      .prepare(
        "SELECT count(*) n FROM material_ocr_artifacts WHERE state='staged'",
      )
      .get().n,
    2,
  );
  assert.equal(
    f.db.db
      .prepare(
        "SELECT json_extract(payload,'$.pages[0].text') text FROM material_intakes WHERE intake_id=?",
      )
      .get(f.intakeId).text,
    "",
  );
  f.db.db.close();
});

test("authorization failure prevents revision creation", async () => {
  const f = await fixture([{ sql: "SELECT 0", bindings: [] }]);
  await assert.rejects(f.service.start(principal(), f.versionId, id(10)));
  assert.equal(
    f.db.db.prepare("SELECT count(*) n FROM material_ocr_revisions").get().n,
    0,
  );
  f.db.db.close();
});

test("revocation during object write leaves a tracked intent without advancing the revision", async () => {
  const f = await fixture();
  const start = await f.service.start(principal(), f.versionId, id(10));
  f.afterPut(() =>
    f.db.db
      .prepare(
        "UPDATE material_upload_receipts SET revoked_at='2026-10-12T12:01:00.000Z'",
      )
      .run(),
  );
  await assert.rejects(
    f.service.stagePage(principal(), start.revisionId, 1, png),
  );
  assert.equal(
    f.db.db.prepare("SELECT state FROM material_ocr_artifacts").get().state,
    "pending",
  );
  assert.equal(
    f.db.db.prepare("SELECT state FROM material_ocr_revisions").get().state,
    "preparing",
  );
  f.db.db.close();
});

test("model source resolves only a live, bound screenshot batch and refuses altered objects", async () => {
  const f = await fixture();
  const actor = { ...principal(), grantRevision: "g:ungranted.o:-" };
  const start = await f.service.start(actor, f.versionId, id(10));
  await f.service.stagePage(actor, start.revisionId, 1, png);
  const queued = await f.service.stagePage(actor, start.revisionId, 2, png);
  const running = {
    ...queued,
    state: "running",
    rowRevision: id(20),
    workDeadline: "2026-10-12T12:03:00.000Z",
  };
  assert.equal(
    await new D1OcrRevisionStore(f.db).checkpoint(queued, running),
    true,
  );
  const input = {
    intakeId: f.intakeId,
    archivedOcrRevisionId: start.revisionId,
    extractedPages: [
      { page: 1, text: "" },
      { page: 2, text: "" },
    ],
    document: {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 2,
    },
    courses: [course],
    generateExercises: true,
    visualBatch: { parentOperationId: id(10), index: 0 },
    operationId: running.checkpoint.plan.batches[0].operationId,
  };
  const options = {
    db: f.db,
    storage: f.storage,
    input,
    capturedOnly: false,
    now: Date.parse("2026-10-12T12:01:00Z"),
  };
  const resolved = await resolveArchivedOcrModelSource(options);
  assert.equal(resolved.context.images.length, 2);
  assert.equal(resolved.context.actor.accountId, aliceId);
  await assert.rejects(
    resolveArchivedOcrModelSource({
      ...options,
      now: Date.parse("2026-10-12T12:04:00Z"),
    }),
  );
  f.objects.set(running.checkpoint.images[0].privateRef, new Uint8Array([1]));
  await assert.rejects(resolveArchivedOcrModelSource(options));
  f.db.db.close();
});

test("unknown delivery recovers the same captured batch without sending again", async () => {
  const f = await fixture(),
    actor = principal(),
    captures = new Map();
  const originalBefore = await readPrivateOriginalSnapshot(
    f.db,
    aliceId,
    f.versionId,
  );
  const start = await f.service.start(actor, f.versionId, id(10));
  await f.service.stagePage(actor, start.revisionId, 1, png);
  await f.service.stagePage(actor, start.revisionId, 2, png);
  let sends = 0,
    recovering = 0;
  const provider = {
    provider: "openai",
    mode: "synthetic",
    async classify(input) {
      sends++;
      const output = {
        visualPages: [
          { page: 1, unit: "page", text: "Synthetic concept A." },
          { page: 2, unit: "page", text: "Synthetic concept B." },
        ],
        draft: {
          schemaVersion: "unnc-stage2-v1",
          classification: {
            courseId: null,
            academicYear: null,
            term: null,
            officialWeek: null,
            materialType: "lecture",
            title: "Synthetic",
            confidence: "low",
            evidence: [],
          },
          tasks: [],
          warnings: [],
          recallQuestions: [
            {
              prompt: "What is concept A?",
              sources: [
                { page: 1, unit: "page", excerpt: "Synthetic concept A." },
              ],
            },
          ],
        },
      };
      captures.set(input.operationId, output);
      throw Error("response lost after capture");
    },
  };
  const runner = new ArchivedOcrRunner({
    db: f.db,
    storage: f.storage,
    provider,
    validator: draftValidator,
    identityChecks: async () => [],
    now: () => new Date("2026-10-12T12:00:00Z"),
    recoverCapture: async (_provider, input) => {
      recovering++;
      const capture = captures.get(input.operationId);
      if (!capture) throw Error("capture missing");
      return capture;
    },
  });
  const unknown = await runner.step(actor, start.revisionId);
  assert.equal(unknown.state, "unknown");
  assert.equal(sends, 1);
  const queued = await runner.step(actor, start.revisionId);
  assert.equal(queued.state, "queued");
  assert.equal(sends, 1);
  const complete = await runner.step(actor, start.revisionId);
  assert.equal(complete.state, "complete");
  assert.equal(sends, 1);
  assert.equal(recovering, 2);
  assert.equal(
    complete.checkpoint.result.pages[0].text,
    "Synthetic concept A.",
  );
  const original = await readPrivateOriginalSnapshot(
    f.db,
    aliceId,
    f.versionId,
  );
  assert.equal(original.sourceDigest, originalBefore.sourceDigest);
  assert.equal(await privateOriginalQuestionSet(original), null);
  const replacement = await privateOcrQuestionSet(f.db, original);
  assert.match(replacement.set.revision, /^private-ocr-v1:/);
  assert.equal(
    replacement.set.questions[0].sourceText[0].text,
    "Synthetic concept A.",
  );
  const learningActor = {
    ...actor,
    capabilities: [...actor.capabilities, "own:learning:read"],
  };
  const materialSource = createD1PrivateLearningSource(f.db, f.storage, {
    materialLifecycle: true,
  });
  assert.equal(
    f.db.db
      .prepare(
        `SELECT CASE WHEN EXISTS (
          SELECT 1 FROM material_ocr_revisions ocr
          WHERE ocr.owner_id=? AND ocr.version_id=? AND ocr.state='complete'
            AND COALESCE(json_array_length(json_extract(ocr.payload,'$.checkpoint.result.draft.recallQuestions')),0)>0
        ) THEN 1 ELSE 0 END n`,
      )
      .get(aliceId, f.versionId).n,
    1,
  );
  const meta = await materialSource.learningSourceMetadata(
    learningActor,
    f.versionId,
  );
  assert.equal(meta?.availability.pageText, "present");
  assert.equal(meta?.availability.initialQuestions, "ready");
  const set = await materialSource.initialQuestions(learningActor, f.versionId);
  assert.deepEqual(set, replacement.set);
  const selection = {
    materialVersionId: f.versionId,
    setId: set.setId,
    setRevision: set.revision,
    questionIds: [set.questions[0].questionId],
  };
  const verified = await resolveLearningSource(
    materialSource,
    learningActor,
    selection,
  );
  const guard = createD1LearningCommitGuard(
    f.db,
    { transactionChecks: async () => [{ sql: "SELECT 1", bindings: [] }] },
    { materialLifecycle: true },
  );
  const checks = await guard.checks(learningActor, verified);
  const results = await f.db.batch(
    checks.map((check) => f.db.prepare(check.sql).bind(...check.bindings)),
  );
  assert.ok(
    results.every((result) => Object.values(result.results[0])[0] === 1),
  );
  const corrupted = structuredClone(complete.checkpoint);
  corrupted.result.pages[0].text = "Changed source";
  f.db.db
    .prepare(
      "UPDATE material_ocr_revisions SET payload=json_set(payload,'$.checkpoint',json(?)) WHERE revision_id=?",
    )
    .run(JSON.stringify(corrupted), start.revisionId);
  await assert.rejects(privateOcrQuestionSet(f.db, original));
  assert.equal(
    await materialSource.initialQuestions(learningActor, f.versionId),
    null,
  );
  assert.equal(
    f.db.db
      .prepare(
        "SELECT json_extract(payload,'$.pages[0].text') text FROM material_intakes WHERE intake_id=?",
      )
      .get(f.intakeId).text,
    "",
  );
  f.db.db.close();
});

test("only a proven unsent child can receive a new child operation", async () => {
  const f = await fixture(),
    actor = principal();
  const start = await f.service.start(actor, f.versionId, id(10));
  await f.service.stagePage(actor, start.revisionId, 1, png);
  const queued = await f.service.stagePage(actor, start.revisionId, 2, png);
  const provider = {
    provider: "openai",
    mode: "synthetic",
    async classify() {
      throw new ModelNotSentError();
    },
  };
  const runner = new ArchivedOcrRunner({
    db: f.db,
    storage: f.storage,
    provider,
    validator: draftValidator,
    identityChecks: async () => [],
    now: () => new Date("2026-10-12T12:00:00Z"),
  });
  const failed = await runner.step(actor, start.revisionId);
  assert.equal(failed.state, "failed");
  assert.equal(failed.checkpoint.plan.batches[0].state, "not_sent");
  const retry = await runner.retryUnsent(actor, start.revisionId);
  assert.equal(retry.state, "queued");
  assert.notEqual(
    retry.checkpoint.plan.batches[0].operationId,
    queued.checkpoint.plan.batches[0].operationId,
  );
  f.db.db.close();
});

test("multiple OCR batches retain completed captures and merge page-bound questions", async () => {
  const f = await fixture([], 4),
    actor = principal(),
    captures = new Map();
  let sends = 0;
  const start = await f.service.start(actor, f.versionId, id(10));
  for (let page = 1; page <= 4; page++)
    await f.service.stagePage(actor, start.revisionId, page, png);
  const provider = {
    provider: "openai",
    mode: "synthetic",
    async classify(input) {
      sends++;
      const pages = input.extractedPages.map(({ page }) => ({
        page,
        unit: "page",
        text: `Synthetic page ${page}.`,
      }));
      const output = {
        visualPages: pages,
        draft: {
          schemaVersion: "unnc-stage2-v1",
          classification: {
            courseId: null,
            academicYear: null,
            term: null,
            officialWeek: null,
            materialType: "lecture",
            title: "Synthetic",
            confidence: "low",
            evidence: [],
          },
          tasks: [],
          warnings: [],
          recallQuestions: [
            {
              prompt: `Explain page ${pages[0].page}.`,
              sources: [
                { page: pages[0].page, unit: "page", excerpt: pages[0].text },
              ],
            },
          ],
        },
      };
      captures.set(input.operationId, output);
      return output;
    },
  };
  const runner = new ArchivedOcrRunner({
    db: f.db,
    storage: f.storage,
    provider,
    validator: draftValidator,
    identityChecks: async () => [],
    now: () => new Date("2026-10-12T12:00:00Z"),
    recoverCapture: async (_provider, input) => captures.get(input.operationId),
  });
  const first = await runner.step(actor, start.revisionId);
  assert.equal(first.state, "queued");
  assert.equal(first.checkpoint.plan.batches[0].state, "complete");
  const second = await runner.step(actor, start.revisionId);
  assert.equal(second.state, "queued");
  assert.equal(sends, 2);
  const complete = await runner.step(actor, start.revisionId);
  assert.equal(complete.state, "complete");
  assert.equal(sends, 2);
  assert.deepEqual(
    complete.checkpoint.result.pages.map((page) => page.page),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    complete.checkpoint.result.draft.recallQuestions.map(
      (question) => question.sources[0].page,
    ),
    [1, 3],
  );
  f.db.db.close();
});

test("a reserved-window abort keeps unknown and does not mint not_sent retry", async () => {
  const f = await fixture(),
    actor = principal();
  const start = await f.service.start(actor, f.versionId, id(10));
  await f.service.stagePage(actor, start.revisionId, 1, png);
  await f.service.stagePage(actor, start.revisionId, 2, png);
  const provider = {
    provider: "openai",
    mode: "synthetic",
    async classify() {
      await new Promise(() => {});
    },
  };
  const runner = new ArchivedOcrRunner({
    db: f.db,
    storage: f.storage,
    provider,
    validator: draftValidator,
    identityChecks: async () => [],
    now: () => new Date("2026-10-12T12:00:00Z"),
    timeoutMs: 40,
  });
  const unknown = await runner.step(actor, start.revisionId);
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.checkpoint.plan.batches[0].state, "unknown");
  assert.equal(unknown.checkpoint.plan.batches[0].retry, undefined);
  await assert.rejects(
    runner.retryUnsent(actor, start.revisionId),
    (error) => error.code === "REVISION_CONFLICT",
  );
  f.db.db.close();
});
