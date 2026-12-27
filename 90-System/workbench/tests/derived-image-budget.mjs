// Synthetic owners only. Counts retained derived-image artifacts, not intake state.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { describeIntakeFailure } from "../lib/intake/failure-diagnostic.ts";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const LIMIT = 100 * 1024 * 1024;
const NOW = "2026-11-23T04:40:28.170Z";
const EXPIRED = "2026-11-20T06:33:32.239Z";
const LIVE = "2026-11-30T04:06:13.443Z";
const api = await stage2Api(
  { after },
  {
    additionalExports:
      'export {IntakeRepository,RECLAIM_CRON_OBJECT_LIMIT,RECLAIM_ON_DEMAND_OBJECT_LIMIT} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {LargePdfPreparationWriter} from "./cloud/intake/large-pdf-preparation.ts";export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export {draftValidator} from "./lib/intake/validation.ts";',
  },
);

function image(ownerId, intakeId, page, byteLength, sha = "c".repeat(64)) {
  const artifactId = crypto.randomUUID();
  return {
    page,
    sha256: sha,
    byteLength,
    mediaType: "image/jpeg",
    privateRef: `visual/${ownerId}/${intakeId}/continuation/${page}-${sha}`,
    artifactId,
  };
}

function manifest(
  ownerId,
  intakeId,
  state,
  retentionUntil,
  images,
  extra = {},
) {
  const revision = crypto.randomUUID();
  return {
    ownerId,
    filename: "synthetic.pdf",
    byteLength: 1200,
    uploadedAt: "2026-11-01T00:00:00.000Z",
    touchedAt: "2026-11-01T00:00:00.000Z",
    original: {
      originalId: crypto.randomUUID(),
      ownerId,
      privateStorageKey: `original/large/${ownerId}/${crypto.randomUUID()}`,
      serverSha256: "a".repeat(64),
    },
    pages: [{ page: 1, text: "", unit: "page" }],
    status: {
      intakeId,
      state,
      revision,
      attempt: 1,
      retentionUntil,
      failure: null,
      receipt: null,
    },
    largePdfPreparation: {
      version: 1,
      originalSha256: "a".repeat(64),
      originalVersion: "fixture-v1",
      sourceHash: "b".repeat(64),
      state: "collecting",
      images,
    },
    ...extra,
  };
}

async function insertIntake(f, record) {
  await f.run(
    "INSERT INTO material_intakes(intake_id,owner_id,state,revision,attempt,retention_until,payload,confirm_gate) VALUES(?,?,?,?,?,?,?,NULL)",
    record.status.intakeId,
    record.ownerId,
    record.status.state,
    record.status.revision,
    record.status.attempt,
    record.status.retentionUntil,
    JSON.stringify(record),
  );
}

async function insertArtifact(
  f,
  img,
  record,
  state,
  formalRef = null,
  intakeId = record.status.intakeId,
) {
  await f.run(
    "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,?,?,?,?,?,?)",
    img.artifactId,
    intakeId,
    record.ownerId,
    img.privateRef,
    record.status.retentionUntil,
    state,
    formalRef,
  );
}

async function reset(f) {
  await f.run("DELETE FROM material_model_calls");
  await f.run("DELETE FROM material_intake_artifacts");
  await f.run("DELETE FROM material_intakes");
}

async function open(t, runtime) {
  const f = await runtimeFixture(t, { api, runtime });
  return { f, repo: new api.IntakeRepository(f.DB) };
}

function localService(repo, storage, now = NOW) {
  return new api.IntakeService({
    repository: repo,
    storage,
    now: () => new Date(now),
    requestDrivenIntake: true,
    parser: {
      async parse() {
        throw new Error("PARSER_NOT_AUTHORIZED");
      },
    },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("MODEL_NOT_AUTHORIZED");
      },
    },
    validator: {
      async validate() {
        throw new Error("VALIDATOR");
      },
    },
    tasks: {
      async prepare() {
        throw new Error("TASKS");
      },
      async verify() {},
    },
    dispatcher: {
      async enqueue() {},
    },
  });
}

function countingDatabase(db, counter) {
  const wrapStatement = (statement) => ({
    query: statement.query,
    values: statement.values,
    _raw: statement,
    bind(...values) {
      return wrapStatement(statement.bind(...values));
    },
    first(...args) {
      counter.queries += 1;
      return statement.first(...args);
    },
    all(...args) {
      counter.queries += 1;
      return statement.all(...args);
    },
    run(...args) {
      counter.queries += 1;
      return statement.run(...args);
    },
    raw(...args) {
      counter.queries += 1;
      return statement.raw(...args);
    },
  });
  return {
    prepare(query) {
      return wrapStatement(db.prepare(query));
    },
    batch(statements) {
      counter.queries += statements.length;
      return db.batch(
        statements.map((statement) => statement._raw ?? statement),
      );
    },
    exec(query) {
      counter.queries += 1;
      return db.exec(query);
    },
  };
}

function countingStorage(f, counter) {
  return {
    async put(key, bytes) {
      return f.storage.put(key, bytes);
    },
    async get(key) {
      return f.storage.get(key);
    },
    async remove(key) {
      counter.queries += 1;
      return f.storage.remove(key);
    },
  };
}

async function insertPublishedOriginal(f, record, cleanRef) {
  const versionId = crypto.randomUUID();
  const hash = record.original.serverSha256;
  const materialId = crypto.randomUUID();
  const storedVersion = {
    version: {
      materialVersionId: versionId,
      materialId,
      courseId: COURSE_ID,
      serverSha256: hash,
      revision: "v1",
    },
    title: "Synthetic private material",
    initial: null,
    manifest: {
      materialVersionId: versionId,
      revision: "v1",
      sanitizerVersion: "synthetic-independent",
      state: "ready",
      pages: [{ page: 1, state: "verified", cleanRef, reason: null }],
    },
  };
  await f.run(
    "INSERT INTO material_versions VALUES(?,?,?,?,?,?)",
    versionId,
    materialId,
    COURSE_ID,
    hash,
    "v1",
    JSON.stringify(storedVersion),
  );
  const original = {
    original: {
      originalId: record.original.originalId,
      ownerId: record.ownerId,
      serverSha256: hash,
      privateStorageKey: record.original.privateStorageKey,
    },
    intakeId: record.status.intakeId,
    mediaType: "application/pdf",
    revision: "o1",
  };
  await f.run(
    "INSERT INTO material_originals VALUES(?,?,?,?,?)",
    record.original.originalId,
    record.ownerId,
    record.status.intakeId,
    original.revision,
    JSON.stringify(original),
  );
  const receipt = {
    receiptId: crypto.randomUUID(),
    intakeId: record.status.intakeId,
    accountId: record.ownerId,
    serverSha256: hash,
    byteLength: record.byteLength,
    originalId: record.original.originalId,
    verifiedAt: "2026-11-01T00:00:00.000Z",
    materialVersionId: versionId,
    committedAt: "2026-11-01T00:00:01.000Z",
    revokedAt: null,
  };
  await f.run(
    "INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,?,?,?)",
    receipt.receiptId,
    record.ownerId,
    record.status.intakeId,
    record.original.originalId,
    versionId,
    receipt.committedAt,
    null,
    JSON.stringify(receipt),
  );
}

function trackingStorage(f, hooks = {}) {
  const puts = [];
  return {
    puts,
    async put(key, bytes) {
      puts.push({ key, byteLength: bytes.length });
      if (hooks.beforePut) await hooks.beforePut(key, bytes);
      await f.storage.put(key, bytes);
    },
    async get(key) {
      return f.storage.get(key);
    },
    async remove(key) {
      if (hooks.beforeRemove) await hooks.beforeRemove(key);
      await f.storage.remove(key);
    },
  };
}

async function parsingRecord(owner, pages, images = []) {
  const record = manifest(owner, crypto.randomUUID(), "parsing", LIVE, images);
  record.pages = pages;
  record.largePdfPreparation.images = images;
  record.largePdfPreparation.sourceHash = await api.requestHash(pages);
  record.largePdfPreparation.originalSha256 = record.original.serverSha256;
  return record;
}

for (const runtime of ["SQLite", "D1"]) {
  test(
    runtime +
      ": a resumable failed checkpoint and a formal artifact each keep the cap",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const failedId = crypto.randomUUID();
      const formalId = crypto.randomUUID();
      const failedImage = image(ALICE, failedId, 1, LIMIT, "8".repeat(64));
      const formalImage = image(BOB, formalId, 1, LIMIT, "9".repeat(64));
      const failed = manifest(ALICE, failedId, "failed", LIVE, [failedImage]);
      const formal = manifest(BOB, formalId, "committed", LIVE, [formalImage]);
      await insertIntake(f, failed);
      await insertIntake(f, formal);
      await insertArtifact(f, failedImage, failed, "temporary");
      await insertArtifact(
        f,
        formalImage,
        formal,
        "formal",
        "formal/still-referenced",
      );
      assert.equal(await repo.largePdfDerivedCapacity(ALICE, 1), false);
      assert.equal(await repo.largePdfDerivedCapacity(BOB, 1), false);
      await repo.markArtifactReclaimed(failedImage.artifactId);
      const bareId = crypto.randomUUID();
      const bare = manifest(ALICE, bareId, "cancelled", EXPIRED, [
        {
          page: 1,
          sha256: "d".repeat(64),
          byteLength: LIMIT,
          mediaType: "image/jpeg",
        },
      ]);
      await insertIntake(f, bare);
      assert.equal(await repo.largePdfDerivedCapacity(ALICE, 1), false);
    },
  );

  test(
    runtime + ": reclaimed derived images stop counting and live ones stay",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const ghostId = crypto.randomUUID();
      const liveId = crypto.randomUUID();
      const formalId = crypto.randomUUID();
      const ghostImage = image(owner, ghostId, 1, LIMIT);
      const liveImage = image(owner, liveId, 1, 1000);
      const unregistered = {
        page: 2,
        sha256: "d".repeat(64),
        byteLength: 5000,
        mediaType: "image/jpeg",
      };
      const formalImage = image(owner, formalId, 1, 3000, "e".repeat(64));
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, [
        ghostImage,
      ]);
      const live = manifest(owner, liveId, "failed", LIVE, [
        liveImage,
        unregistered,
      ]);
      const formal = manifest(owner, formalId, "committed", EXPIRED, [
        formalImage,
      ]);
      await insertIntake(f, ghost);
      await insertIntake(f, live);
      await insertIntake(f, formal);
      await insertArtifact(f, ghostImage, ghost, "reclaimed");
      await insertArtifact(f, liveImage, live, "temporary");
      await insertArtifact(f, formalImage, formal, "formal", "formal/kept");
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), true);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 85300), true);
      const held = manifest(owner, crypto.randomUUID(), "cancelled", EXPIRED, [
        image(owner, "pending", 1, LIMIT - 1000, "f".repeat(64)),
      ]);
      held.largePdfPreparation.images[0].privateRef = `visual/${owner}/${held.status.intakeId}/continuation/1-${"f".repeat(64)}`;
      await insertIntake(f, held);
      await insertArtifact(
        f,
        held.largePdfPreparation.images[0],
        held,
        "temporary",
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      await repo.markArtifactReclaimed(
        held.largePdfPreparation.images[0].artifactId,
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), true);
    },
  );

  test(
    runtime + ": cleanup_pending still counts until the artifact is reclaimed",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const intakeId = crypto.randomUUID();
      const img = image(owner, intakeId, 1, LIMIT, "1".repeat(64));
      const record = manifest(owner, intakeId, "cancelled", EXPIRED, [img]);
      await insertIntake(f, record);
      await insertArtifact(f, img, record, "temporary");
      await f.storage.put(img.privateRef, Uint8Array.of(1, 2, 3, 4));
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      assert.equal(
        await repo.claimOrphanArtifact(img.artifactId, img.privateRef, NOW),
        true,
      );
      assert.equal(
        (await f.storage.get(img.privateRef)) instanceof Uint8Array,
        true,
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      await f.storage.remove(img.privateRef);
      await repo.markArtifactReclaimed(img.artifactId);
      assert.equal(await f.storage.get(img.privateRef), null);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), true);
    },
  );

  test(
    runtime +
      ": expired cancelled cleanup releases quota and keeps live receipts",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const calls = { model: 0, parse: 0, dispatch: 0 };
      const service = new api.IntakeService({
        repository: repo,
        storage: f.storage,
        now: () => new Date(NOW),
        requestDrivenIntake: true,
        parser: {
          async parse() {
            calls.parse++;
            throw new Error("PARSER_NOT_AUTHORIZED");
          },
        },
        provider: {
          provider: "deepseek",
          mode: "synthetic",
          async classify() {
            calls.model++;
            throw new Error("MODEL_NOT_AUTHORIZED");
          },
        },
        validator: {
          async validate() {
            throw new Error("VALIDATOR");
          },
        },
        tasks: {
          async prepare() {
            throw new Error("TASKS");
          },
          async verify() {},
        },
        dispatcher: {
          async enqueue() {
            calls.dispatch++;
          },
        },
      });
      const ghostId = crypto.randomUUID();
      const failedId = crypto.randomUUID();
      const quotedId = crypto.randomUUID();
      const ghostImage = image(owner, ghostId, 1, LIMIT, "2".repeat(64));
      const failedImage = image(owner, failedId, 1, 1000, "3".repeat(64));
      const quotedImage = image(owner, quotedId, 1, 2000, "4".repeat(64));
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, [
        ghostImage,
      ]);
      const failed = manifest(owner, failedId, "failed", LIVE, [failedImage]);
      const quoted = manifest(owner, quotedId, "awaiting_confirmation", LIVE, [
        quotedImage,
      ]);
      const quotedOperation = crypto.randomUUID();
      quoted.visualBatches = {
        version: 1,
        parentOperationId: quotedOperation,
        batches: [
          { index: 0, state: "unknown", operationId: crypto.randomUUID() },
        ],
      };
      quoted.status.modelJob = {
        operationId: quotedOperation,
        state: "unknown",
        revision: quoted.status.revision,
        attempt: 1,
        intent: "recall_questions",
      };
      const receipt = JSON.stringify({
        state: "unknown",
        result: { billing: "reported" },
        outputHash: "9".repeat(64),
      });
      const attemptId = crypto.randomUUID();
      await insertIntake(f, ghost);
      await insertIntake(f, failed);
      await insertIntake(f, quoted);
      await insertArtifact(f, ghostImage, ghost, "temporary");
      await insertArtifact(f, failedImage, failed, "temporary");
      await insertArtifact(f, quotedImage, quoted, "temporary");
      await f.storage.put(ghostImage.privateRef, Uint8Array.of(9));
      await f.storage.put(failedImage.privateRef, Uint8Array.of(8));
      await f.storage.put(quotedImage.privateRef, Uint8Array.of(7));
      const originalKey = `original/large/${owner}/${crypto.randomUUID()}`;
      const originalId = crypto.randomUUID();
      await f.run(
        "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'pending',NULL)",
        originalId,
        owner,
        originalKey,
        EXPIRED,
      );
      await f.storage.put(originalKey, Uint8Array.of(6));
      await f.run(
        "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?, 'unknown', ?)",
        attemptId,
        quotedId,
        receipt,
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      const affected = await service.reclaim(false);
      assert.ok(affected.includes(ghostId));
      assert.equal(affected.includes(failedId), false);
      assert.equal(affected.includes(quotedId), false);
      assert.equal(await f.storage.get(ghostImage.privateRef), null);
      assert.ok(await f.storage.get(failedImage.privateRef));
      assert.ok(await f.storage.get(quotedImage.privateRef));
      assert.ok(await f.storage.get(originalKey));
      const ghostRow = await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(ghostImage.artifactId)
        .first();
      assert.equal(ghostRow.state, "reclaimed");
      const failedRow = await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(failedImage.artifactId)
        .first();
      assert.equal(failedRow.state, "temporary");
      const kept = await repo.load(quotedId);
      assert.equal(
        JSON.stringify(kept.visualBatches),
        JSON.stringify(quoted.visualBatches),
      );
      assert.equal(kept.status.modelJob.state, "unknown");
      const call = await f.DB.prepare(
        "SELECT state,payload FROM material_model_calls WHERE attempt_id=?",
      )
        .bind(attemptId)
        .first();
      assert.equal(call.state, "unknown");
      assert.equal(call.payload, receipt);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), true);
      assert.equal(calls.model, 0);
      assert.equal(calls.parse, 0);
      assert.equal(calls.dispatch, 0);
      await reset(f);
    },
  );

  test(
    runtime +
      ": append near 85300 uses the same retained sum before put and at commit",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const currentId = crypto.randomUUID();
      const otherId = crypto.randomUUID();
      const currentImage = image(owner, currentId, 1, 1000, "a".repeat(64));
      const otherImage = image(
        owner,
        otherId,
        1,
        LIMIT - 85300 - 1000,
        "b".repeat(64),
      );
      const ghostId = crypto.randomUUID();
      const ghostImage = image(owner, ghostId, 1, 50_000_000, "c".repeat(64));
      const pages = [
        { page: 1, text: "", unit: "page" },
        { page: 2, text: "", unit: "page" },
      ];
      const current = manifest(owner, currentId, "parsing", LIVE, [
        currentImage,
      ]);
      current.pages = pages;
      current.largePdfPreparation.sourceHash = await api.requestHash(pages);
      current.largePdfPreparation.originalSha256 =
        current.original.serverSha256;
      const other = manifest(owner, otherId, "failed", LIVE, [otherImage]);
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, [
        ghostImage,
      ]);
      await insertIntake(f, current);
      await insertIntake(f, other);
      await insertIntake(f, ghost);
      await insertArtifact(f, currentImage, current, "temporary");
      await insertArtifact(f, otherImage, other, "temporary");
      await insertArtifact(f, ghostImage, ghost, "reclaimed");
      const puts = [];
      const storage = {
        async put(key, bytes) {
          puts.push(key);
          await f.storage.put(key, bytes);
        },
        async get(key) {
          return f.storage.get(key);
        },
        async remove(key) {
          return f.storage.remove(key);
        },
      };
      const over = await (async () => {
        const bytes = new Uint8Array(85301);
        const sha256 = await api.bytesHash(bytes);
        const writer = new api.LargePdfPreparationWriter(
          structuredClone(current),
          repo,
          storage,
          [],
          "fixture-v1",
        );
        try {
          await writer.append(
            { page: 2, sha256, byteLength: 85301, mediaType: "image/jpeg" },
            bytes,
          );
          return { result: "accepted" };
        } catch (error) {
          return {
            result: "rejected",
            status: error.status,
            code: error.code,
            reason: error.failureReason,
            retryable: error.retryable,
          };
        }
      })();
      assert.deepEqual(over, {
        result: "rejected",
        status: 413,
        code: "INVALID_INPUT",
        reason: "derived_image_budget",
        retryable: false,
      });
      assert.deepEqual(puts, []);
      const bytes = new Uint8Array(85300);
      const sha256 = await api.bytesHash(bytes);
      const observed = Object.create(repo);
      let preflights = 0;
      observed.largePdfDerivedCapacity = (...args) => {
        preflights++;
        return repo.largePdfDerivedCapacity(...args);
      };
      const writer = new api.LargePdfPreparationWriter(
        structuredClone(current),
        observed,
        storage,
        [],
        "fixture-v1",
        async () => assert.fail("within budget"),
      );
      await writer.append(
        { page: 2, sha256, byteLength: 85300, mediaType: "image/jpeg" },
        bytes,
      );
      assert.equal(puts.length, 1);
      assert.equal(preflights, 1);
      await writer.append(
        { page: 2, sha256, byteLength: 85300, mediaType: "image/jpeg" },
        bytes,
      );
      assert.equal(puts.length, 1);
      assert.equal(writer.record.largePdfPreparation.images.length, 2);
      const huge = manifest(owner, crypto.randomUUID(), "parsing", LIVE, [
        image(owner, "doc", 1, 32 * 1024 * 1024 - 10, "d".repeat(64)),
      ]);
      huge.pages = pages;
      huge.largePdfPreparation.sourceHash = await api.requestHash(pages);
      huge.largePdfPreparation.images[0].privateRef = `visual/${owner}/${huge.status.intakeId}/continuation/1-${"d".repeat(64)}`;
      let capacityCalls = 0;
      const documentWriter = new api.LargePdfPreparationWriter(
        huge,
        {
          async largePdfDerivedCapacity() {
            capacityCalls++;
            return true;
          },
        },
        storage,
        [],
        "fixture-v1",
      );
      const tiny = new Uint8Array(11);
      await assert.rejects(
        documentWriter.append(
          {
            page: 2,
            sha256: await api.bytesHash(tiny),
            byteLength: 11,
            mediaType: "image/jpeg",
          },
          tiny,
        ),
        (error) => error.status === 413 && error.failureReason === undefined,
      );
      assert.equal(capacityCalls, 0);
    },
  );

  test(
    runtime + ": concurrent commits cannot pass the same retained cap",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const fillerId = crypto.randomUUID();
      const fillerImage = image(
        owner,
        fillerId,
        1,
        LIMIT - 100,
        "e".repeat(64),
      );
      const filler = manifest(owner, fillerId, "failed", LIVE, [fillerImage]);
      await insertIntake(f, filler);
      await insertArtifact(f, fillerImage, filler, "temporary");
      async function fresh(byteLength) {
        const intakeId = crypto.randomUUID();
        const pages = [{ page: 1, text: "", unit: "page" }];
        const record = manifest(owner, intakeId, "parsing", LIVE, []);
        record.pages = pages;
        record.largePdfPreparation.images = [];
        record.largePdfPreparation.sourceHash = await api.requestHash(pages);
        record.largePdfPreparation.originalSha256 =
          record.original.serverSha256;
        await insertIntake(f, record);
        const bytes = new Uint8Array(byteLength);
        const sha = await api.bytesHash(bytes);
        const artifact = await repo.stageContinuationArtifact(
          record,
          1,
          sha,
          true,
        );
        const next = structuredClone(record);
        next.status.revision = crypto.randomUUID();
        next.touchedAt = NOW;
        next.largePdfPreparation = {
          ...record.largePdfPreparation,
          images: [
            {
              page: 1,
              sha256: sha,
              byteLength,
              mediaType: "image/jpeg",
              ...artifact,
            },
          ],
        };
        return repo.commitLargePdfVisualPage(record, next, artifact, []);
      }
      const results = await Promise.all([fresh(60), fresh(60)]);
      assert.deepEqual(results.filter(Boolean).length, 1);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 41), false);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 40), true);
    },
  );

  test(
    runtime +
      ": a text privateRef with no same-owner artifact still fills the 85300 boundary",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      async function only(record) {
        await reset(f);
        await insertIntake(f, record);
      }
      const missingId = crypto.randomUUID();
      const missing = image(
        owner,
        missingId,
        1,
        LIMIT - 85300 + 1,
        "a".repeat(64),
      );
      await only(manifest(owner, missingId, "failed", LIVE, [missing]));
      assert.equal(await repo.largePdfDerivedCapacity(owner, 85300), false);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 85299), true);
      const exactId = crypto.randomUUID();
      const exact = image(owner, exactId, 1, LIMIT - 85300, "b".repeat(64));
      await only(manifest(owner, exactId, "failed", LIVE, [exact]));
      assert.equal(await repo.largePdfDerivedCapacity(owner, 85300), true);
      const legacyId = crypto.randomUUID();
      const legacy = manifest(owner, legacyId, "cancelled", EXPIRED, []);
      legacy.largePdfPreparation.images = [
        {
          page: 1,
          sha256: "c".repeat(64),
          byteLength: LIMIT - 85300 + 1,
          mediaType: "image/jpeg",
          privateRef: "legacy/page-1",
          artifactId: crypto.randomUUID(),
        },
      ];
      await only(legacy);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 85300), false);
      const foreignId = crypto.randomUUID();
      const foreign = image(
        owner,
        foreignId,
        1,
        LIMIT - 85300 + 1,
        "d".repeat(64),
      );
      await only(manifest(owner, foreignId, "failed", LIVE, [foreign]));
      const bobId = crypto.randomUUID();
      const bobImage = {
        ...foreign,
        artifactId: crypto.randomUUID(),
      };
      const bob = manifest(BOB, bobId, "failed", LIVE, [bobImage]);
      await insertIntake(f, bob);
      await insertArtifact(f, bobImage, bob, "temporary");
      assert.equal(await repo.largePdfDerivedCapacity(owner, 85300), false);
      const bareId = crypto.randomUUID();
      await only(
        manifest(owner, bareId, "failed", LIVE, [
          {
            page: 1,
            sha256: "e".repeat(64),
            byteLength: LIMIT - 85300 + 1,
            mediaType: "image/jpeg",
          },
        ]),
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 85300), false);
      const releasedId = crypto.randomUUID();
      const released = image(owner, releasedId, 1, LIMIT, "f".repeat(64));
      const releasedRecord = manifest(owner, releasedId, "cancelled", EXPIRED, [
        released,
      ]);
      await only(releasedRecord);
      await insertArtifact(f, released, releasedRecord, "reclaimed");
      await insertArtifact(
        f,
        { ...released, artifactId: crypto.randomUUID() },
        releasedRecord,
        "reclaimed",
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), true);
    },
  );

  test(
    runtime +
      ": duplicate refs and mixed artifact rows charge the retained byteLength once",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const dupId = crypto.randomUUID();
      const larger = image(owner, dupId, 1, 60000, "a".repeat(64));
      const smaller = image(owner, dupId, 2, 40000, "b".repeat(64));
      smaller.privateRef = larger.privateRef;
      const duplicated = manifest(owner, dupId, "failed", LIVE, [
        larger,
        smaller,
      ]);
      const fillerId = crypto.randomUUID();
      const filler = image(
        owner,
        fillerId,
        1,
        LIMIT - 60000 - 1000,
        "c".repeat(64),
      );
      const fillerRecord = manifest(owner, fillerId, "failed", LIVE, [filler]);
      await insertIntake(f, duplicated);
      await insertIntake(f, fillerRecord);
      await insertArtifact(f, larger, duplicated, "temporary");
      await insertArtifact(f, filler, fillerRecord, "temporary");
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1000), true);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1001), false);
      await reset(f);
      const mixedId = crypto.randomUUID();
      const mixed = image(owner, mixedId, 1, 60000, "d".repeat(64));
      const mixedRecord = manifest(owner, mixedId, "failed", LIVE, [mixed]);
      const mixedFillerId = crypto.randomUUID();
      const mixedFiller = image(
        owner,
        mixedFillerId,
        1,
        LIMIT - 60000 - 1,
        "e".repeat(64),
      );
      await insertIntake(f, mixedRecord);
      await insertIntake(
        f,
        manifest(owner, mixedFillerId, "failed", LIVE, [mixedFiller]),
      );
      await insertArtifact(f, mixed, mixedRecord, "reclaimed");
      await insertArtifact(
        f,
        { ...mixed, artifactId: crypto.randomUUID() },
        mixedRecord,
        "temporary",
      );
      await insertArtifact(
        f,
        mixedFiller,
        manifest(owner, mixedFillerId, "failed", LIVE, [mixedFiller]),
        "temporary",
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), true);
      await reset(f);
      const capped = image(
        owner,
        crypto.randomUUID(),
        1,
        LIMIT,
        "f".repeat(64),
      );
      const cappedRecord = manifest(owner, capped.artifactId, "failed", LIVE, [
        capped,
      ]);
      cappedRecord.status.intakeId = crypto.randomUUID();
      capped.privateRef = `visual/${owner}/${cappedRecord.status.intakeId}/continuation/1-${"f".repeat(64)}`;
      cappedRecord.largePdfPreparation.images = [capped];
      await insertIntake(f, cappedRecord);
      await insertArtifact(f, capped, cappedRecord, "reclaimed");
      await insertArtifact(
        f,
        { ...capped, artifactId: crypto.randomUUID() },
        cappedRecord,
        "temporary",
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      await reset(f);
      const sharedId = crypto.randomUUID();
      const shared = image(owner, sharedId, 1, 60000, "9".repeat(64));
      const sharedRecord = manifest(owner, sharedId, "failed", LIVE, [shared]);
      sharedRecord.largePdfPreparation.reservations = [
        {
          privateRef: shared.privateRef,
          byteLength: 40000,
          artifactId: shared.artifactId,
        },
      ];
      const sharedFiller = image(
        owner,
        crypto.randomUUID(),
        1,
        LIMIT - 60000 - 1000,
        "8".repeat(64),
      );
      const sharedFillerRecord = manifest(
        owner,
        crypto.randomUUID(),
        "failed",
        LIVE,
        [sharedFiller],
      );
      sharedFiller.privateRef = `visual/${owner}/${sharedFillerRecord.status.intakeId}/continuation/1-${"8".repeat(64)}`;
      sharedFillerRecord.largePdfPreparation.images = [sharedFiller];
      await insertIntake(f, sharedRecord);
      await insertIntake(f, sharedFillerRecord);
      await insertArtifact(f, shared, sharedRecord, "temporary");
      await insertArtifact(f, sharedFiller, sharedFillerRecord, "temporary");
      // 60000 and 40000 on one ref, plus a 1000 probe. MAX leaves exactly
      // 1000. MIN would still accept 1001. SUM would reject 1000.
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1000), true);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1001), false);
    },
  );

  test(
    runtime + ": a non-integer byteLength charges the 250000 image cap",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const fillerId = crypto.randomUUID();
      const filler = image(owner, fillerId, 1, LIMIT - 250000, "d".repeat(64));
      const fillerRecord = manifest(owner, fillerId, "failed", LIVE, [filler]);
      const weirdId = crypto.randomUUID();
      const weird = image(owner, weirdId, 1, 1.5, "e".repeat(64));
      const weirdRecord = manifest(owner, weirdId, "failed", LIVE, [weird]);
      await insertIntake(f, fillerRecord);
      await insertIntake(f, weirdRecord);
      await insertArtifact(f, filler, fillerRecord, "temporary");
      await insertArtifact(f, weird, weirdRecord, "temporary");
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
    },
  );

  test(
    runtime +
      ": a put that loses commit keeps the exact reservation and a retry does not double it",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const fillerId = crypto.randomUUID();
      const filler = image(owner, fillerId, 1, LIMIT - 85300, "a".repeat(64));
      await insertIntake(
        f,
        manifest(owner, fillerId, "failed", LIVE, [filler]),
      );
      await insertArtifact(
        f,
        filler,
        manifest(owner, fillerId, "failed", LIVE, [filler]),
        "temporary",
      );
      const pages = [
        { page: 1, text: "", unit: "page" },
        { page: 2, text: "", unit: "page" },
      ];
      const current = await parsingRecord(owner, pages);
      await insertIntake(f, current);
      const storage = trackingStorage(f);
      const bytes = new Uint8Array(85300);
      const sha256 = await api.bytesHash(bytes);
      const losing = Object.create(repo);
      losing.commitLargePdfVisualPage = async (...args) => {
        const bumped = crypto.randomUUID();
        await f.run(
          "UPDATE material_intakes SET revision=?,payload=json_set(payload,'$.status.revision',?) WHERE intake_id=?",
          bumped,
          bumped,
          current.status.intakeId,
        );
        return repo.commitLargePdfVisualPage(...args);
      };
      const writer = new api.LargePdfPreparationWriter(
        structuredClone(current),
        losing,
        storage,
        [],
        "fixture-v1",
      );
      const lost = await writer
        .append(
          { page: 1, sha256, byteLength: 85300, mediaType: "image/jpeg" },
          bytes,
        )
        .then(
          () => ({ result: "accepted" }),
          (error) => ({
            result: "rejected",
            status: error.status,
            reason: error.failureReason,
          }),
        );
      assert.equal(lost.result, "rejected");
      assert.equal(lost.status, 409);
      assert.equal(storage.puts.length, 1);
      assert.equal(storage.puts[0].byteLength, 85300);
      const reserved = await repo.load(current.status.intakeId);
      assert.equal(reserved.largePdfPreparation.images.length, 0);
      assert.equal(reserved.largePdfPreparation.reservations.length, 1);
      assert.equal(
        reserved.largePdfPreparation.reservations[0].byteLength,
        85300,
      );
      const storedPayload = await f.DB.prepare(
        "SELECT length(payload) AS n FROM material_intakes WHERE intake_id=?",
      )
        .bind(current.status.intakeId)
        .first();
      const growth = Number(storedPayload.n) - JSON.stringify(current).length;
      assert.ok(growth > 0 && growth < 1500);
      assert.ok(
        await f.storage.get(
          reserved.largePdfPreparation.reservations[0].privateRef,
        ),
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      const again = new Uint8Array(1);
      again[0] = 1;
      const againSha = await api.bytesHash(again);
      const blocked = new api.LargePdfPreparationWriter(
        structuredClone(reserved),
        repo,
        storage,
        [],
        "fixture-v1",
      );
      const second = await blocked
        .append(
          { page: 1, sha256: againSha, byteLength: 1, mediaType: "image/jpeg" },
          again,
        )
        .then(
          () => ({ result: "accepted" }),
          (error) => ({
            result: "rejected",
            status: error.status,
            reason: error.failureReason,
          }),
        );
      assert.deepEqual(second, {
        result: "rejected",
        status: 413,
        reason: "derived_image_budget",
      });
      assert.equal(storage.puts.length, 1);
      const retry = new api.LargePdfPreparationWriter(
        structuredClone(await repo.load(current.status.intakeId)),
        repo,
        storage,
        [],
        "fixture-v1",
      );
      await retry.append(
        { page: 1, sha256, byteLength: 85300, mediaType: "image/jpeg" },
        bytes,
      );
      const saved = await repo.load(current.status.intakeId);
      assert.equal(saved.largePdfPreparation.images.length, 1);
      assert.equal(saved.largePdfPreparation.images[0].byteLength, 85300);
      assert.equal(saved.largePdfPreparation.reservations, undefined);
      assert.equal(storage.puts.length, 2);
      const rows = await f.DB.prepare(
        "SELECT count(*) AS n FROM material_intake_artifacts WHERE private_ref=?",
      )
        .bind(saved.largePdfPreparation.images[0].privateRef)
        .first();
      assert.equal(Number(rows.n), 1);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
    },
  );

  test(
    runtime +
      ": a storage exception reserves the unstored page once and a new ref cannot stack past the cap",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const fillerId = crypto.randomUUID();
      const filler = image(owner, fillerId, 1, LIMIT - 1000, "a".repeat(64));
      const fillerRecord = manifest(owner, fillerId, "failed", LIVE, [filler]);
      await insertIntake(f, fillerRecord);
      await insertArtifact(f, filler, fillerRecord, "temporary");
      const current = await parsingRecord(owner, [
        { page: 1, text: "", unit: "page" },
        { page: 2, text: "", unit: "page" },
      ]);
      await insertIntake(f, current);
      let failPut = true;
      const storage = trackingStorage(f, {
        async beforePut() {
          if (failPut) throw new Error("storage unavailable");
        },
      });
      const bytes = new Uint8Array(1000);
      const sha256 = await api.bytesHash(bytes);
      const writer = new api.LargePdfPreparationWriter(
        structuredClone(current),
        repo,
        storage,
        [],
        "fixture-v1",
      );
      await assert.rejects(
        writer.append(
          { page: 1, sha256, byteLength: 1000, mediaType: "image/jpeg" },
          bytes,
        ),
        (error) => error.message === "storage unavailable",
      );
      assert.equal(storage.puts.length, 1);
      const reserved = await repo.load(current.status.intakeId);
      assert.equal(reserved.largePdfPreparation.images.length, 0);
      assert.equal(reserved.largePdfPreparation.reservations.length, 1);
      assert.equal(
        reserved.largePdfPreparation.reservations[0].byteLength,
        1000,
      );
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      const other = new Uint8Array(1000);
      other[0] = 1;
      const otherSha = await api.bytesHash(other);
      const stacked = new api.LargePdfPreparationWriter(
        structuredClone(reserved),
        repo,
        storage,
        [],
        "fixture-v1",
      );
      const blocked = await stacked
        .append(
          {
            page: 1,
            sha256: otherSha,
            byteLength: 1000,
            mediaType: "image/jpeg",
          },
          other,
        )
        .then(
          () => "accepted",
          (error) => error.failureReason,
        );
      assert.equal(blocked, "derived_image_budget");
      assert.equal(storage.puts.length, 1);
      const still = await repo.load(current.status.intakeId);
      assert.equal(still.largePdfPreparation.reservations.length, 1);
      assert.equal(still.largePdfPreparation.reservations[0].byteLength, 1000);
      failPut = false;
      const retry = new api.LargePdfPreparationWriter(
        structuredClone(still),
        repo,
        storage,
        [],
        "fixture-v1",
      );
      await retry.append(
        { page: 1, sha256, byteLength: 1000, mediaType: "image/jpeg" },
        bytes,
      );
      const saved = await repo.load(current.status.intakeId);
      assert.equal(saved.largePdfPreparation.images.length, 1);
      assert.equal(saved.largePdfPreparation.images[0].byteLength, 1000);
      assert.equal(saved.largePdfPreparation.reservations, undefined);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      const artifacts = await f.DB.prepare(
        "SELECT count(*) AS n FROM material_intake_artifacts WHERE private_ref=?",
      )
        .bind(saved.largePdfPreparation.images[0].privateRef)
        .first();
      assert.equal(Number(artifacts.n), 1);
    },
  );

  test(
    runtime +
      ": expired uncommitted reservations release and live artifacts stay",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const expiredId = crypto.randomUUID();
      const expiredImage = image(owner, expiredId, 1, 200, "a".repeat(64));
      const expired = manifest(owner, expiredId, "cancelled", EXPIRED, []);
      expired.largePdfPreparation.images = [];
      expired.largePdfPreparation.reservations = [
        {
          privateRef: expiredImage.privateRef,
          byteLength: expiredImage.byteLength,
          artifactId: expiredImage.artifactId,
        },
      ];
      const liveId = crypto.randomUUID();
      const liveImage = image(owner, liveId, 1, 1000, "b".repeat(64));
      const live = manifest(owner, liveId, "failed", LIVE, [liveImage]);
      const activeId = crypto.randomUUID();
      const activeImage = image(
        owner,
        activeId,
        1,
        LIMIT - 1100,
        "c".repeat(64),
      );
      const active = manifest(owner, activeId, "parsing", LIVE, []);
      active.largePdfPreparation.images = [];
      active.largePdfPreparation.reservations = [
        {
          privateRef: activeImage.privateRef,
          byteLength: activeImage.byteLength,
          artifactId: activeImage.artifactId,
        },
      ];
      await insertIntake(f, expired);
      await insertIntake(f, live);
      await insertIntake(f, active);
      await insertArtifact(f, expiredImage, expired, "pending", null, null);
      await insertArtifact(f, liveImage, live, "temporary");
      await insertArtifact(f, activeImage, active, "pending", null, null);
      await f.storage.put(expiredImage.privateRef, Uint8Array.of(1));
      await f.storage.put(liveImage.privateRef, Uint8Array.of(2));
      await f.storage.put(activeImage.privateRef, Uint8Array.of(3));
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      const service = localService(repo, f.storage);
      await service.reclaim(false);
      assert.equal(await f.storage.get(expiredImage.privateRef), null);
      assert.ok(await f.storage.get(liveImage.privateRef));
      assert.ok(await f.storage.get(activeImage.privateRef));
      const expiredRow = await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(expiredImage.artifactId)
        .first();
      const liveRow = await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(liveImage.artifactId)
        .first();
      const activeRow = await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(activeImage.artifactId)
        .first();
      assert.equal(expiredRow.state, "reclaimed");
      assert.equal(liveRow.state, "temporary");
      assert.equal(activeRow.state, "pending");
      assert.equal((await repo.load(activeId)).status.state, "parsing");
      assert.equal(await repo.largePdfDerivedCapacity(owner, 100), true);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 101), false);
    },
  );

  test(
    runtime + ": a failed delete leaves the uncommitted reservation counted",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const expiredId = crypto.randomUUID();
      const expiredImage = image(owner, expiredId, 1, LIMIT, "a".repeat(64));
      const expired = manifest(owner, expiredId, "cancelled", EXPIRED, []);
      expired.largePdfPreparation.images = [];
      expired.largePdfPreparation.reservations = [
        {
          privateRef: expiredImage.privateRef,
          byteLength: expiredImage.byteLength,
          artifactId: expiredImage.artifactId,
        },
      ];
      const liveId = crypto.randomUUID();
      const liveImage = image(owner, liveId, 1, 1, "b".repeat(64));
      const live = manifest(owner, liveId, "failed", LIVE, [liveImage]);
      await insertIntake(f, expired);
      await insertIntake(f, live);
      await insertArtifact(f, expiredImage, expired, "pending", null, null);
      await insertArtifact(f, liveImage, live, "temporary");
      await f.storage.put(expiredImage.privateRef, Uint8Array.of(1));
      await f.storage.put(liveImage.privateRef, Uint8Array.of(2));
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
      const storage = trackingStorage(f, {
        async beforeRemove(key) {
          if (key === expiredImage.privateRef) throw new Error("remove failed");
        },
      });
      await localService(repo, storage).reclaim(false);
      assert.ok(await f.storage.get(expiredImage.privateRef));
      assert.ok(await f.storage.get(liveImage.privateRef));
      const expiredRow = await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(expiredImage.artifactId)
        .first();
      const liveRow = await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(liveImage.artifactId)
        .first();
      assert.equal(expiredRow.state, "cleanup_pending");
      assert.equal(liveRow.state, "temporary");
      assert.equal(await repo.largePdfDerivedCapacity(owner, 1), false);
    },
  );

  test(
    runtime +
      ": a rewrite cannot drop a charged manifest, and reclaim can release it",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const intakeId = crypto.randomUUID();
      const kept = image(owner, intakeId, 1, 60000, "a".repeat(64));
      const reserved = image(owner, intakeId, 2, 40000, "b".repeat(64));
      const record = manifest(owner, intakeId, "failed", LIVE, [kept]);
      record.largePdfPreparation.reservations = [
        {
          privateRef: reserved.privateRef,
          byteLength: reserved.byteLength,
          artifactId: reserved.artifactId,
        },
      ];
      await insertIntake(f, record);
      await insertArtifact(f, kept, record, "temporary");
      await insertArtifact(f, reserved, record, "pending", null, null);
      await f.run(
        "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,NULL,?,?,?,'reclaimed',NULL)",
        crypto.randomUUID(),
        BOB,
        kept.privateRef,
        LIVE,
      );
      const drop = structuredClone(record);
      delete drop.largePdfPreparation;
      drop.status.revision = crypto.randomUUID();
      drop.touchedAt = "2026-11-23T05:00:00.000Z";
      let dropped = false;
      try {
        dropped = await repo.change(record, drop);
      } catch {
        dropped = false;
      }
      assert.equal(dropped, false);
      const unchanged = await repo.load(intakeId);
      assert.equal(unchanged.status.revision, record.status.revision);
      assert.equal(unchanged.largePdfPreparation.images[0].byteLength, 60000);
      assert.equal(
        unchanged.largePdfPreparation.reservations[0].byteLength,
        40000,
      );
      const cancel = structuredClone(unchanged);
      cancel.status.state = "cancelled";
      cancel.status.revision = crypto.randomUUID();
      cancel.touchedAt = "2026-11-23T05:01:00.000Z";
      const racingDrop = structuredClone(unchanged);
      delete racingDrop.largePdfPreparation;
      racingDrop.status.revision = crypto.randomUUID();
      racingDrop.touchedAt = "2026-11-23T05:01:00.000Z";
      const raced = await Promise.all([
        repo.change(unchanged, racingDrop).then(
          (ok) => ok,
          () => false,
        ),
        repo.change(unchanged, cancel).then(
          (ok) => ok,
          () => false,
        ),
      ]);
      assert.equal(raced[0], false);
      const afterRace = await repo.load(intakeId);
      assert.equal(afterRace.largePdfPreparation.images[0].byteLength, 60000);
      assert.equal(
        afterRace.largePdfPreparation.reservations[0].byteLength,
        40000,
      );
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(kept.artifactId)
            .first()
        ).state,
        "temporary",
      );
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(reserved.artifactId)
            .first()
        ).state,
        "pending",
      );
      await f.run(
        "UPDATE material_intake_artifacts SET state='reclaimed' WHERE artifact_id=?",
        kept.artifactId,
      );
      const oneLeft = await repo.load(intakeId);
      const dropOne = structuredClone(oneLeft);
      delete dropOne.largePdfPreparation;
      dropOne.status.revision = crypto.randomUUID();
      dropOne.touchedAt = "2026-11-23T05:02:00.000Z";
      let partial = false;
      try {
        partial = await repo.change(oneLeft, dropOne);
      } catch {
        partial = false;
      }
      assert.equal(partial, false);
      assert.equal(
        (await repo.load(intakeId)).largePdfPreparation.reservations[0]
          .byteLength,
        40000,
      );
      await f.run(
        "UPDATE material_intake_artifacts SET state='reclaimed' WHERE artifact_id=?",
        reserved.artifactId,
      );
      const released = await repo.load(intakeId);
      const clear = structuredClone(released);
      delete clear.largePdfPreparation;
      clear.status.revision = crypto.randomUUID();
      clear.touchedAt = "2026-11-23T05:03:00.000Z";
      assert.equal(await repo.change(released, clear), true);
      assert.equal((await repo.load(intakeId)).largePdfPreparation, undefined);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 250000), true);
    },
  );

  test(
    runtime +
      ": concurrent writers leave at most one object inside the retained cap",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const fillerId = crypto.randomUUID();
      const filler = image(owner, fillerId, 1, LIMIT - 100, "e".repeat(64));
      const fillerRecord = manifest(owner, fillerId, "failed", LIVE, [filler]);
      await insertIntake(f, fillerRecord);
      await insertArtifact(f, filler, fillerRecord, "temporary");
      const storage = trackingStorage(f);
      async function once(byteLength) {
        const record = await parsingRecord(owner, [
          { page: 1, text: "", unit: "page" },
        ]);
        await insertIntake(f, record);
        const bytes = new Uint8Array(byteLength);
        const sha256 = await api.bytesHash(bytes);
        const writer = new api.LargePdfPreparationWriter(
          record,
          repo,
          storage,
          [],
          "fixture-v1",
        );
        try {
          await writer.append(
            { page: 1, sha256, byteLength, mediaType: "image/jpeg" },
            bytes,
          );
          return "ok";
        } catch (error) {
          return error.failureReason ?? error.code;
        }
      }
      const results = await Promise.all([once(60), once(60)]);
      assert.deepEqual(results.filter((item) => item === "ok").length, 1);
      assert.equal(storage.puts.length, 1);
      assert.equal(storage.puts[0].byteLength, 60);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 41), false);
      assert.equal(await repo.largePdfDerivedCapacity(owner, 40), true);
      const pending = await f.DB.prepare(
        "SELECT count(*) AS n FROM material_intake_artifacts WHERE owner_id=? AND state='pending'",
      )
        .bind(owner)
        .first();
      assert.equal(Number(pending.n), 0);
    },
  );

  test(
    runtime +
      ": cancelled visuals release immediately and expired failed ones wait for reclaim",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const cancelledId = crypto.randomUUID();
      const expiredFailedId = crypto.randomUUID();
      const liveFailedId = crypto.randomUUID();
      const parsingId = crypto.randomUUID();
      const formalId = crypto.randomUUID();
      const cancelledImage = image(
        owner,
        cancelledId,
        1,
        40_000_000,
        "1".repeat(64),
      );
      const expiredFailedImage = image(
        owner,
        expiredFailedId,
        1,
        20_000_000,
        "2".repeat(64),
      );
      const liveFailedImage = image(
        owner,
        liveFailedId,
        1,
        10_000,
        "3".repeat(64),
      );
      const parsingImage = image(owner, parsingId, 1, 8000, "4".repeat(64));
      const formalImage = image(owner, formalId, 1, 7000, "5".repeat(64));
      const cancelled = manifest(owner, cancelledId, "cancelled", LIVE, [
        cancelledImage,
      ]);
      const expiredFailed = manifest(
        owner,
        expiredFailedId,
        "failed",
        EXPIRED,
        [expiredFailedImage],
      );
      const liveFailed = manifest(owner, liveFailedId, "failed", LIVE, [
        liveFailedImage,
      ]);
      const parsing = manifest(owner, parsingId, "parsing", LIVE, [
        parsingImage,
      ]);
      parsing.workDeadline = "2026-11-30T05:00:00.000Z";
      const formal = manifest(owner, formalId, "committed", LIVE, [
        formalImage,
      ]);
      await insertIntake(f, cancelled);
      await insertIntake(f, expiredFailed);
      await insertIntake(f, liveFailed);
      await insertIntake(f, parsing);
      await insertIntake(f, formal);
      await insertArtifact(f, cancelledImage, cancelled, "temporary");
      await insertArtifact(f, expiredFailedImage, expiredFailed, "temporary");
      await insertArtifact(f, liveFailedImage, liveFailed, "temporary");
      await insertArtifact(f, parsingImage, parsing, "temporary");
      await insertArtifact(
        f,
        formalImage,
        formal,
        "formal",
        "formal/still-referenced",
      );
      await f.storage.put(cancelledImage.privateRef, Uint8Array.of(1));
      await f.storage.put(expiredFailedImage.privateRef, Uint8Array.of(2));
      await f.storage.put(liveFailedImage.privateRef, Uint8Array.of(3));
      await f.storage.put(parsingImage.privateRef, Uint8Array.of(4));
      await f.storage.put(formalImage.privateRef, Uint8Array.of(5));
      const quotedId = crypto.randomUUID();
      const receipt = JSON.stringify({
        state: "unknown",
        result: { billing: "reported" },
        outputHash: "9".repeat(64),
      });
      const attemptId = crypto.randomUUID();
      const quoted = manifest(
        owner,
        quotedId,
        "awaiting_confirmation",
        LIVE,
        [],
      );
      delete quoted.largePdfPreparation;
      await insertIntake(f, quoted);
      await f.run(
        "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?, 'unknown', ?)",
        attemptId,
        quotedId,
        receipt,
      );
      const service = localService(repo, f.storage);
      await service.reclaim(false, { ownerId: owner, intakeId: cancelledId });
      assert.equal(await f.storage.get(cancelledImage.privateRef), null);
      assert.ok(await f.storage.get(expiredFailedImage.privateRef));
      assert.ok(await f.storage.get(liveFailedImage.privateRef));
      assert.ok(await f.storage.get(parsingImage.privateRef));
      assert.ok(await f.storage.get(formalImage.privateRef));
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(cancelledImage.artifactId)
            .first()
        ).state,
        "reclaimed",
      );
      assert.equal(
        (await repo.load(cancelledId)).largePdfPreparation,
        undefined,
      );
      assert.equal((await repo.load(cancelledId)).status.state, "cancelled");
      assert.equal((await repo.load(expiredFailedId)).status.state, "failed");
      assert.equal((await repo.load(parsingId)).status.state, "parsing");
      await service.reclaim(false, { ownerId: owner });
      assert.equal(await f.storage.get(expiredFailedImage.privateRef), null);
      assert.ok(await f.storage.get(liveFailedImage.privateRef));
      assert.ok(await f.storage.get(parsingImage.privateRef));
      assert.ok(await f.storage.get(formalImage.privateRef));
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(expiredFailedImage.artifactId)
            .first()
        ).state,
        "reclaimed",
      );
      const call = await f.DB.prepare(
        "SELECT state,payload FROM material_model_calls WHERE attempt_id=?",
      )
        .bind(attemptId)
        .first();
      assert.equal(call.state, "unknown");
      assert.equal(call.payload, receipt);
    },
  );

  test(
    runtime +
      ": budget reject reclaims expired cancelled quota then writes, and still names a full live cap",
    async (t) => {
      const { f, repo } = await open(t, runtime);
      const owner = ALICE;
      const ghostId = crypto.randomUUID();
      const ghostImage = image(owner, ghostId, 1, LIMIT - 80, "a".repeat(64));
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, [
        ghostImage,
      ]);
      const liveId = crypto.randomUUID();
      const liveImage = image(owner, liveId, 1, 50, "b".repeat(64));
      const live = manifest(owner, liveId, "failed", LIVE, [liveImage]);
      const pages = [{ page: 1, text: "", unit: "page" }];
      const current = await parsingRecord(owner, pages);
      await insertIntake(f, ghost);
      await insertIntake(f, live);
      await insertIntake(f, current);
      await insertArtifact(f, ghostImage, ghost, "temporary");
      await insertArtifact(f, liveImage, live, "temporary");
      await f.storage.put(ghostImage.privateRef, Uint8Array.of(1));
      await f.storage.put(liveImage.privateRef, Uint8Array.of(2));
      const storage = trackingStorage(f);
      const service = localService(repo, storage);
      const bytes = new Uint8Array(60);
      const sha256 = await api.bytesHash(bytes);
      const writer = new api.LargePdfPreparationWriter(
        current,
        repo,
        storage,
        [],
        "fixture-v1",
        (ownerId) => service.reclaim(false, { ownerId }),
      );
      await writer.append(
        { page: 1, sha256, byteLength: 60, mediaType: "image/jpeg" },
        bytes,
      );
      assert.equal(await f.storage.get(ghostImage.privateRef), null);
      assert.ok(await f.storage.get(liveImage.privateRef));
      assert.equal(storage.puts.length, 1);
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(ghostImage.artifactId)
            .first()
        ).state,
        "reclaimed",
      );
      const heldId = crypto.randomUUID();
      const heldImage = image(owner, heldId, 1, LIMIT, "c".repeat(64));
      const held = manifest(owner, heldId, "failed", LIVE, [heldImage]);
      await insertIntake(f, held);
      await insertArtifact(f, heldImage, held, "temporary");
      await f.storage.put(heldImage.privateRef, Uint8Array.of(7));
      const blocked = await parsingRecord(owner, pages);
      await insertIntake(f, blocked);
      const over = new Uint8Array(100);
      const overSha = await api.bytesHash(over);
      const blockedWriter = new api.LargePdfPreparationWriter(
        blocked,
        repo,
        storage,
        [],
        "fixture-v1",
        (ownerId) => service.reclaim(false, { ownerId }),
      );
      await assert.rejects(
        blockedWriter.append(
          {
            page: 1,
            sha256: overSha,
            byteLength: 100,
            mediaType: "image/jpeg",
          },
          over,
        ),
        (error) =>
          error.failureReason === "derived_image_budget" &&
          error.status === 413 &&
          error.code === "INVALID_INPUT",
      );
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(heldImage.artifactId)
            .first()
        ).state,
        "temporary",
      );
      const raceId = crypto.randomUUID();
      const raceImage = image(owner, raceId, 1, 3000, "d".repeat(64));
      const race = manifest(owner, raceId, "cancelled", EXPIRED, [raceImage]);
      await insertIntake(f, race);
      await insertArtifact(f, raceImage, race, "temporary");
      await f.storage.put(raceImage.privateRef, Uint8Array.of(6));
      const [first, second] = await Promise.all([
        repo.claimOrphanArtifact(
          raceImage.artifactId,
          raceImage.privateRef,
          NOW,
        ),
        repo.claimOrphanArtifact(
          raceImage.artifactId,
          raceImage.privateRef,
          NOW,
        ),
      ]);
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(raceImage.artifactId)
            .first()
        ).state,
        "cleanup_pending",
      );
      assert.equal(Number(first) + Number(second), 1);
      assert.ok(await f.storage.get(raceImage.privateRef));
      assert.ok(await f.storage.get(liveImage.privateRef));
      assert.ok(await f.storage.get(heldImage.privateRef));
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(liveImage.artifactId)
            .first()
        ).state,
        "temporary",
      );
      assert.equal(
        await repo.claimOrphanArtifact(
          raceImage.artifactId,
          raceImage.privateRef,
          NOW,
        ),
        false,
      );
      assert.equal(
        await repo.retryCleanupPendingArtifact(
          raceImage.artifactId,
          raceImage.privateRef,
          NOW,
        ),
        true,
      );
    },
  );

  test(
    runtime +
      ": formal-reference reclaim_pending does not spin and keeps verified clean",
    async (t) => {
      const { f } = await open(t, runtime);
      const counter = { queries: 0 };
      const repo = new api.IntakeRepository(countingDatabase(f.DB, counter));
      const storage = countingStorage(f, counter);
      const service = localService(repo, storage);
      const owner = ALICE;
      const intakeId = crypto.randomUUID();
      const visual = image(owner, intakeId, 1, 4000, "e".repeat(64));
      const clean = {
        ...image(owner, intakeId, 1, 5000, "f".repeat(64)),
        privateRef: `clean/${owner}/${intakeId}/1-f`,
      };
      const record = manifest(owner, intakeId, "reclaim_pending", EXPIRED, [
        visual,
      ]);
      await insertIntake(f, record);
      await insertArtifact(f, visual, record, "temporary");
      await insertArtifact(f, clean, record, "temporary");
      await f.storage.put(visual.privateRef, Uint8Array.of(1));
      await f.storage.put(clean.privateRef, Uint8Array.of(2));
      await insertPublishedOriginal(f, record, clean.privateRef);
      counter.queries = 0;
      await service.reclaim(false);
      const firstFormalQueries = counter.queries;
      console.log(
        JSON.stringify({
          derivedImageBudget: "formal-ref-first",
          runtime,
          rounds: service.lastReclaimStats.rounds,
          objects: service.lastReclaimStats.objects,
          queries: firstFormalQueries,
        }),
      );
      assert.equal(service.lastReclaimStats.rounds, 1);
      assert.equal(service.lastReclaimStats.objects, 1);
      assert.ok(firstFormalQueries < 40);
      assert.equal(await f.storage.get(visual.privateRef), null);
      assert.ok(await f.storage.get(clean.privateRef));
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intakes WHERE intake_id=?",
          )
            .bind(intakeId)
            .first()
        ).state,
        "reclaim_pending",
      );
      counter.queries = 0;
      await service.reclaim(false);
      console.log(
        JSON.stringify({
          derivedImageBudget: "formal-ref-spin",
          runtime,
          rounds: service.lastReclaimStats.rounds,
          objects: service.lastReclaimStats.objects,
          queries: counter.queries,
        }),
      );
      assert.equal(service.lastReclaimStats.rounds, 1);
      assert.equal(service.lastReclaimStats.objects, 0);
      assert.ok(counter.queries < 30);
      assert.ok(await f.storage.get(clean.privateRef));
    },
  );

  test(
    runtime +
      ": on-demand reclaim early-stops a 350-object backlog under the D1 budget",
    async (t) => {
      const { f } = await open(t, runtime);
      const counter = { queries: 0 };
      const repo = new api.IntakeRepository(countingDatabase(f.DB, counter));
      const storage = countingStorage(f, counter);
      const service = localService(repo, storage);
      const owner = ALICE;
      const ghostId = crypto.randomUUID();
      const pageBytes = 300000;
      const images = [];
      for (let page = 1; page <= 350; page += 1) {
        const img = image(
          owner,
          ghostId,
          page,
          pageBytes,
          page.toString(16).padStart(64, "0"),
        );
        images.push(img);
      }
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, images);
      await insertIntake(f, ghost);
      for (const img of images) {
        await insertArtifact(f, img, ghost, "temporary");
        await f.storage.put(img.privateRef, Uint8Array.of(1));
      }
      assert.equal(await repo.largePdfDerivedCapacity(owner, 250000), false);
      const pages = [{ page: 1, text: "", unit: "page" }];
      const current = await parsingRecord(owner, pages);
      await insertIntake(f, current);
      const bytes = new Uint8Array(250000);
      const sha256 = await api.bytesHash(bytes);
      const writer = new api.LargePdfPreparationWriter(
        current,
        repo,
        storage,
        [],
        "fixture-v1",
        (ownerId, neededBytes) =>
          service.reclaim(false, {
            ownerId,
            neededBytes,
            objectLimit: api.RECLAIM_ON_DEMAND_OBJECT_LIMIT,
          }),
      );
      counter.queries = 0;
      await writer.append(
        { page: 1, sha256, byteLength: 250000, mediaType: "image/jpeg" },
        bytes,
      );
      const onDemandQueries = counter.queries;
      console.log(
        JSON.stringify({
          derivedImageBudget: "on-demand-350",
          runtime,
          rounds: service.lastReclaimStats.rounds,
          objects: service.lastReclaimStats.objects,
          queries: onDemandQueries,
        }),
      );
      assert.equal(service.lastReclaimStats.rounds, 1);
      assert.ok(
        service.lastReclaimStats.objects <= api.RECLAIM_ON_DEMAND_OBJECT_LIMIT,
      );
      assert.ok(service.lastReclaimStats.objects >= 1);
      assert.ok(
        onDemandQueries < 300,
        "on-demand D1 queries " + onDemandQueries,
      );
      const remaining = await f.DB.prepare(
        "SELECT count(*) n FROM material_intake_artifacts WHERE intake_id=? AND state!='reclaimed'",
      )
        .bind(ghostId)
        .first();
      assert.ok(remaining.n > 300);
      assert.ok(
        await f.storage.get(
          writer.record.largePdfPreparation.images[0].privateRef,
        ),
      );
    },
  );

  test(
    runtime +
      ": production-like 65 MiB live plus 338 expired 120 KiB pages frees a write",
    async (t) => {
      const { f } = await open(t, runtime);
      const counter = { queries: 0 };
      const repo = new api.IntakeRepository(countingDatabase(f.DB, counter));
      const storage = countingStorage(f, counter);
      const service = localService(repo, storage);
      const owner = ALICE;
      const liveId = crypto.randomUUID();
      const liveBytes = 65 * 1024 * 1024;
      const liveImage = image(owner, liveId, 1, liveBytes, "a".repeat(64));
      const live = manifest(owner, liveId, "failed", LIVE, [liveImage]);
      await insertIntake(f, live);
      await insertArtifact(f, liveImage, live, "temporary");
      await f.storage.put(liveImage.privateRef, Uint8Array.of(1));
      const ghostId = crypto.randomUUID();
      const expiredEach = 120 * 1024;
      const images = [];
      for (let page = 1; page <= 338; page += 1) {
        images.push(
          image(
            owner,
            ghostId,
            page,
            expiredEach,
            page.toString(16).padStart(64, "0"),
          ),
        );
      }
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, images);
      await insertIntake(f, ghost);
      for (const img of images) {
        await insertArtifact(f, img, ghost, "temporary");
        await f.storage.put(img.privateRef, Uint8Array.of(1));
      }
      const pageBytes = 250000;
      assert.equal(await repo.largePdfDerivedCapacity(owner, pageBytes), false);
      const current = await parsingRecord(owner, [
        { page: 1, text: "", unit: "page" },
      ]);
      await insertIntake(f, current);
      const bytes = new Uint8Array(pageBytes);
      const sha256 = await api.bytesHash(bytes);
      const writer = new api.LargePdfPreparationWriter(
        current,
        repo,
        storage,
        [],
        "fixture-v1",
        (ownerId, neededBytes) =>
          service.reclaim(false, {
            ownerId,
            neededBytes,
            objectLimit: api.RECLAIM_ON_DEMAND_OBJECT_LIMIT,
          }),
      );
      counter.queries = 0;
      await writer.append(
        {
          page: 1,
          sha256,
          byteLength: pageBytes,
          mediaType: "image/jpeg",
        },
        bytes,
      );
      console.log(
        JSON.stringify({
          derivedImageBudget: "production-338",
          runtime,
          rounds: service.lastReclaimStats.rounds,
          objects: service.lastReclaimStats.objects,
          queries: counter.queries,
          onDemandLimit: api.RECLAIM_ON_DEMAND_OBJECT_LIMIT,
        }),
      );
      assert.equal(api.RECLAIM_ON_DEMAND_OBJECT_LIMIT, 80);
      assert.equal(service.lastReclaimStats.rounds, 1);
      assert.ok(
        service.lastReclaimStats.objects > 32,
        "32-object cap cannot clear the 65 MiB + 338-page overage",
      );
      assert.ok(
        service.lastReclaimStats.objects <= api.RECLAIM_ON_DEMAND_OBJECT_LIMIT,
      );
      assert.ok(
        counter.queries < 400,
        "production-like D1 queries " + counter.queries,
      );
      assert.ok(await f.storage.get(liveImage.privateRef));
      assert.ok(
        await f.storage.get(
          writer.record.largePdfPreparation.images[0].privateRef,
        ),
      );
    },
  );

  test(
    runtime +
      ": cron reclaimStorage batches 350 objects below the D1 query ceiling",
    async (t) => {
      const { f } = await open(t, runtime);
      const counter = { queries: 0 };
      const repo = new api.IntakeRepository(countingDatabase(f.DB, counter));
      const storage = countingStorage(f, counter);
      const service = localService(repo, storage);
      const owner = ALICE;
      const ghostId = crypto.randomUUID();
      const images = [];
      for (let page = 1; page <= 350; page += 1) {
        const img = image(
          owner,
          ghostId,
          page,
          2000,
          page.toString(16).padStart(64, "0"),
        );
        images.push(img);
      }
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, images);
      await insertIntake(f, ghost);
      for (const img of images) {
        await insertArtifact(f, img, ghost, "temporary");
        await f.storage.put(img.privateRef, Uint8Array.of(1));
      }
      let remaining = 350;
      let calls = 0;
      const perCall = [];
      while (remaining > 0 && calls < 10) {
        counter.queries = 0;
        await service.reclaim(false, {
          objectLimit: api.RECLAIM_CRON_OBJECT_LIMIT,
        });
        calls += 1;
        perCall.push({
          objects: service.lastReclaimStats.objects,
          queries: counter.queries,
          rounds: service.lastReclaimStats.rounds,
        });
        assert.equal(service.lastReclaimStats.rounds, 1);
        assert.ok(
          service.lastReclaimStats.objects <= api.RECLAIM_CRON_OBJECT_LIMIT,
        );
        assert.ok(counter.queries < 500, "cron D1 queries " + counter.queries);
        remaining = (
          await f.DB.prepare(
            "SELECT count(*) n FROM material_intake_artifacts WHERE intake_id=? AND state!='reclaimed'",
          )
            .bind(ghostId)
            .first()
        ).n;
      }
      console.log(
        JSON.stringify({
          derivedImageBudget: "cron-350",
          runtime,
          calls,
          remaining,
          perCall,
        }),
      );
      assert.equal(remaining, 0);
      assert.ok(calls >= 5);
      assert.ok(calls <= 6);
      assert.ok(perCall.every((item) => item.queries < 500));
    },
  );

  test(
    runtime +
      ": request-driven reconcile leaves storage, scheduled reclaimStorage does not",
    async (t) => {
      const f = await runtimeFixture(t, {
        api,
        runtime,
        runtimeOptions: { requestDrivenIntake: true },
      });
      const owner = ALICE;
      const ghostId = crypto.randomUUID();
      const ghostImage = image(owner, ghostId, 1, 4000, "d".repeat(64));
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, [
        ghostImage,
      ]);
      await insertIntake(f, ghost);
      await insertArtifact(f, ghostImage, ghost, "temporary");
      await f.storage.put(ghostImage.privateRef, Uint8Array.of(9));
      assert.deepEqual(await f.instance.reconcile(false), []);
      assert.ok(await f.storage.get(ghostImage.privateRef));
      const affected = await f.instance.reclaimStorage(false);
      assert.ok(
        affected.includes(ghostImage.artifactId) || affected.includes(ghostId),
      );
      assert.equal(await f.storage.get(ghostImage.privateRef), null);
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(ghostImage.artifactId)
            .first()
        ).state,
        "reclaimed",
      );
    },
  );

  test(
    runtime +
      ": request-driven scheduled reconcile calls reclaimStorage without scanning outbox",
    async (t) => {
      const f = await runtimeFixture(t, {
        api,
        runtime,
        runtimeOptions: { requestDrivenIntake: true },
      });
      const owner = ALICE;
      const ghostId = crypto.randomUUID();
      const ghostImage = image(owner, ghostId, 1, 4000, "a".repeat(64));
      const ghost = manifest(owner, ghostId, "cancelled", EXPIRED, [
        ghostImage,
      ]);
      await insertIntake(f, ghost);
      await insertArtifact(f, ghostImage, ghost, "temporary");
      await f.storage.put(ghostImage.privateRef, Uint8Array.of(9));
      let reclaimCalls = 0;
      let reconcileCalls = 0;
      const reclaimStorage = f.instance.reclaimStorage.bind(f.instance);
      const reconcile = f.instance.reconcile.bind(f.instance);
      f.instance.reclaimStorage = async (dryRun) => {
        reclaimCalls += 1;
        return reclaimStorage(dryRun);
      };
      f.instance.reconcile = async (dryRun) => {
        reconcileCalls += 1;
        const result = await reconcile(dryRun);
        assert.deepEqual(result, []);
        return result;
      };
      f.env.STAGE2_MAINTENANCE_ENABLED = "true";
      await api.reconcileScheduledStage2(f.env, "30 14 * * *");
      assert.equal(reconcileCalls, 1);
      assert.equal(reclaimCalls, 1);
      assert.equal(await f.storage.get(ghostImage.privateRef), null);
    },
  );
}

test("reclaim uses existing artifact CAS and never emits runtime DDL", () => {
  const repository = fs.readFileSync(
    path.resolve(import.meta.dirname, "../cloud/intake/repository.ts"),
    "utf8",
  );
  const service = fs.readFileSync(
    path.resolve(import.meta.dirname, "../cloud/intake/service.ts"),
    "utf8",
  );
  assert.doesNotMatch(repository, /CREATE TABLE/i);
  assert.doesNotMatch(repository, /material_artifact_cleanup_leases/);
  assert.doesNotMatch(service, /CREATE TABLE/i);
  assert.doesNotMatch(service, /material_artifact_cleanup_leases/);
  assert.match(repository, /state IN \('pending','temporary'\)/);
});

test("account derived-image budget is named without blaming the file", () => {
  const message = describeIntakeFailure("derived_image_budget", null, {
    preparedPages: 109,
    totalPages: 120,
  });
  assert.match(message, /账号的页面图像保存空间不足/);
  assert.match(message, /这份资料已保存 109\/120 页图像/);
  assert.match(message, /仍在保留期的检查点/);
  assert.match(message, /继续读取/);
  assert.doesNotMatch(message, /读取文件时达到处理限制/);
  assert.doesNotMatch(message, /E2E|5df399b2|其他资料/);
  assert.equal(
    describeIntakeFailure("parser_limit"),
    "读取文件时达到处理限制。可缩小或拆分文件后重新上传。",
  );
});

test("a full account stops the scan once and does not resend a reported batch", async (t) => {
  const f = await runtimeFixture(t, {
    api,
    runtime: "SQLite",
    runtimeOptions: { requestDrivenIntake: true },
    largeUploadSchema: true,
    async beforeRuntime({ DB, run }) {
      const sql = fs
        .readFileSync(
          path.resolve(
            import.meta.dirname,
            "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
          ),
          "utf8",
        )
        .replace(/^--.*$/gm, "");
      for (const statement of sql
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean))
        await run(statement);
      for (const statement of stage3SchemaPlan(
        "0010-owner-material-lifecycle.sql",
      ).statements)
        await run(statement);
      api.bindAccountLifecycle(DB, []);
      api.bindSiteMaintenance(DB);
    },
  });
  const repo = new api.IntakeRepository(f.DB, { largeUploads: true });
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic.pdf");
  form.set("file", new Blob([textPdf()]), "synthetic.pdf");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "true");
  const uploaded = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploaded.status, 200);
  const status = await uploaded.json();
  const record = await repo.load(status.intakeId);
  const body = await f.storage.get(record.original.privateStorageKey);
  const jpeg = new Uint8Array(200);
  jpeg[0] = 9;
  const imageSha = await api.bytesHash(jpeg);
  const rendered = [];
  record.status.state = "parsing";
  record.status.revision = crypto.randomUUID();
  record.status.receipt = null;
  record.status.draft = null;
  delete record.status.modelJob;
  record.draft = null;
  record.status.failure = null;
  delete record.failureDiagnostic;
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 2,
  };
  record.original.privateStorageKey = `original/large/${record.ownerId}/${record.original.originalId}`;
  record.pages = [
    { page: 1, text: "", unit: "page" },
    { page: 2, text: "", unit: "page" },
  ];
  record.textParse = {
    version: 1,
    originalSha256: record.original.serverSha256,
    totalPages: 2,
    emptyPages: 2,
  };
  record.workDeadline = null;
  record.largePdfPreparation = {
    version: 1,
    originalSha256: record.original.serverSha256,
    originalVersion: "fixture-v1",
    sourceHash: await api.requestHash(record.pages),
    state: "collecting",
    images: [],
  };
  record.autoProcess.state = "queued";
  record.autoProcess.stage = "parse";
  record.autoProcess.errorCode = null;
  record.autoProcess.lease = null;
  await f.run(
    "UPDATE material_intakes SET state=?,revision=?,attempt=?,payload=? WHERE intake_id=?",
    record.status.state,
    record.status.revision,
    record.status.attempt,
    JSON.stringify(record),
    record.status.intakeId,
  );
  const originalRow = await f.DB.prepare(
    "SELECT payload FROM material_originals WHERE original_id=?",
  )
    .bind(record.original.originalId)
    .first();
  const original = JSON.parse(originalRow.payload);
  original.original = record.original;
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  const fillerId = crypto.randomUUID();
  const fillerImage = image(
    ALICE,
    fillerId,
    1,
    LIMIT - jpeg.length + 1,
    "6".repeat(64),
  );
  // This runner uses the current clock. Keep both fixtures live for the
  // same retention window as the upload instead of a fixed historical date.
  const liveUntil = record.status.retentionUntil;
  const filler = manifest(ALICE, fillerId, "failed", liveUntil, [fillerImage]);
  await insertIntake(f, filler);
  await insertArtifact(f, fillerImage, filler, "temporary");
  const quotedId = crypto.randomUUID();
  const quotedImage = image(ALICE, quotedId, 1, 2000, "7".repeat(64));
  const quoted = manifest(ALICE, quotedId, "awaiting_confirmation", liveUntil, [
    quotedImage,
  ]);
  const quotedOperation = crypto.randomUUID();
  quoted.visualBatches = {
    version: 1,
    parentOperationId: quotedOperation,
    batches: [{ index: 0, state: "unknown", operationId: crypto.randomUUID() }],
  };
  quoted.status.modelJob = {
    operationId: quotedOperation,
    state: "unknown",
    revision: quoted.status.revision,
    attempt: 1,
  };
  const receipt = JSON.stringify({
    state: "unknown",
    result: { billing: "reported" },
    outputHash: "8".repeat(64),
  });
  const attemptId = crypto.randomUUID();
  await insertIntake(f, quoted);
  await insertArtifact(f, quotedImage, quoted, "temporary");
  await f.run(
    "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?, 'unknown', ?)",
    attemptId,
    quotedId,
    receipt,
  );
  const bucket = {
    async head() {
      return { size: body.length, version: "fixture-v1" };
    },
    async get(_key, options) {
      const bytes = options?.range
        ? body.subarray(
            options.range.offset,
            options.range.offset + options.range.length,
          )
        : body;
      return {
        size: body.length,
        version: "fixture-v1",
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
    },
  };
  const service = new api.IntakeService({
    repository: repo,
    storage: f.storage,
    parser: api.createIntakeDocumentParser(),
    largeOriginalStorage: new api.R2LargeUploadStorage(bucket),
    largePdfRangeRenderer: {
      async render(_reader, page) {
        rendered.push(page);
        return {
          page,
          pageCount: 2,
          bytes: jpeg,
          sha256: imageSha,
          mediaType: "image/jpeg",
        };
      },
      async renderPages(reader, pages, signal, onRendered) {
        const collected = [];
        for (const page of pages) {
          const visual = await this.render(reader, page, signal);
          await onRendered?.(visual);
          collected.push(visual);
        }
        return collected;
      },
    },
    provider: { mode: "synthetic", provider: "deepseek" },
    validator: api.draftValidator,
    tasks: {},
    autoDraft: true,
    requestDrivenIntake: true,
  });
  await api.runAutomaticUploads(repo, service, false, false, {
    ownerId: ALICE,
    intakeId: record.status.intakeId,
  });
  const failed = await repo.load(record.status.intakeId);
  assert.equal(failed.status.state, "failed");
  assert.equal(failed.failureDiagnostic.reason, "derived_image_budget");
  assert.equal(failed.status.failure.retryable, false);
  assert.equal(failed.largePdfPreparation.images.length, 0);
  assert.deepEqual(rendered, [1]);
  await api.runAutomaticUploads(repo, service, false, false, {
    ownerId: ALICE,
    intakeId: record.status.intakeId,
  });
  assert.deepEqual(rendered, [1]);
  const kept = await repo.load(quotedId);
  assert.equal(kept.status.modelJob.state, "unknown");
  assert.equal(kept.visualBatches.batches[0].state, "unknown");
  const call = await f.DB.prepare(
    "SELECT state,payload FROM material_model_calls WHERE attempt_id=?",
  )
    .bind(attemptId)
    .first();
  assert.equal(call.state, "unknown");
  assert.equal(call.payload, receipt);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_model_calls WHERE intake_id=?",
      )
        .bind(record.status.intakeId)
        .first()
    ).n,
    0,
  );
});

// Premise: every derived image still in storage is always listed in
// largePdfPreparation.images or reservations. Counterexamples are an explicit
// enqueue that sets generateExercises false. Complete text archives through
// prepareOriginalWithoutModel. Incomplete text falls into parseAutomatic.
// Both used to delete the manifest while the objects stayed.

async function seedGenerateExercisesSwitch(t, { complete, withImages }) {
  const f = await runtimeFixture(t, {
    api,
    runtime: "SQLite",
    runtimeOptions: { requestDrivenIntake: true },
    largeUploadSchema: true,
    async beforeRuntime({ DB, run }) {
      const sql = fs
        .readFileSync(
          path.resolve(
            import.meta.dirname,
            "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
          ),
          "utf8",
        )
        .replace(/^--.*$/gm, "");
      for (const statement of sql
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean))
        await run(statement);
      for (const statement of stage3SchemaPlan(
        "0010-owner-material-lifecycle.sql",
      ).statements)
        await run(statement);
      api.bindAccountLifecycle(DB, []);
      api.bindSiteMaintenance(DB);
    },
  });
  const repo = new api.IntakeRepository(f.DB, { largeUploads: true });
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic.pdf");
  form.set("file", new Blob([textPdf()]), "synthetic.pdf");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "true");
  const uploaded = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const status = await uploaded.json();
  const record = await repo.load(status.intakeId);
  const body = await f.storage.get(record.original.privateStorageKey);
  record.status.state = "parsing";
  record.status.revision = crypto.randomUUID();
  record.status.receipt = null;
  record.status.draft = null;
  delete record.status.modelJob;
  record.draft = null;
  record.status.failure = null;
  delete record.failureDiagnostic;
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 2,
  };
  record.pages = complete
    ? [
        { page: 1, text: "甲", unit: "page" },
        { page: 2, text: "乙", unit: "page" },
      ]
    : [{ page: 1, text: "甲", unit: "page" }];
  record.textParse = {
    version: 1,
    originalSha256: record.original.serverSha256,
    totalPages: 2,
    emptyPages: 0,
  };
  record.workDeadline = null;
  record.autoProcess.state = "queued";
  record.autoProcess.stage = "parse";
  record.autoProcess.errorCode = null;
  record.autoProcess.lease = null;
  record.autoProcess.generateExercises = true;
  let kept;
  let reserved;
  if (withImages) {
    kept = image(ALICE, record.status.intakeId, 1, LIMIT / 2, "a".repeat(64));
    reserved = image(
      ALICE,
      record.status.intakeId,
      2,
      LIMIT / 2,
      "b".repeat(64),
    );
    record.largePdfPreparation = {
      version: 1,
      originalSha256: record.original.serverSha256,
      originalVersion: "fixture-v1",
      sourceHash: await api.requestHash(record.pages),
      state: "collecting",
      images: [kept],
      reservations: [
        {
          privateRef: reserved.privateRef,
          byteLength: reserved.byteLength,
          artifactId: reserved.artifactId,
        },
      ],
    };
  } else delete record.largePdfPreparation;
  await f.run(
    "UPDATE material_intakes SET state=?,revision=?,attempt=?,payload=? WHERE intake_id=?",
    record.status.state,
    record.status.revision,
    record.status.attempt,
    JSON.stringify(record),
    record.status.intakeId,
  );
  const formalId = crypto.randomUUID();
  const formalImage = image(ALICE, formalId, 1, 1000, "c".repeat(64));
  const formal = manifest(ALICE, formalId, "committed", LIVE, [formalImage]);
  const quotedId = crypto.randomUUID();
  const quoted = manifest(ALICE, quotedId, "awaiting_confirmation", LIVE, []);
  delete quoted.largePdfPreparation;
  const attemptId = crypto.randomUUID();
  const receipt = JSON.stringify({
    state: "unknown",
    result: { billing: "reported" },
    outputHash: "8".repeat(64),
  });
  if (withImages) {
    await f.storage.put(kept.privateRef, Uint8Array.of(1));
    await f.storage.put(reserved.privateRef, Uint8Array.of(2));
    await insertArtifact(f, kept, record, "temporary");
    await insertArtifact(
      f,
      reserved,
      { ...record, status: { ...record.status, retentionUntil: EXPIRED } },
      "pending",
      null,
      null,
    );
    await insertIntake(f, formal);
    await insertArtifact(
      f,
      formalImage,
      formal,
      "formal",
      formalImage.privateRef,
    );
    await f.storage.put(formalImage.privateRef, Uint8Array.of(3));
    await insertIntake(f, quoted);
    await f.run(
      "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?, 'unknown', ?)",
      attemptId,
      quotedId,
      receipt,
    );
  }
  const rendered = [];
  const bucket = {
    async head() {
      return { size: body.length, version: "fixture-v1" };
    },
    async get(_key, options) {
      const bytes = options?.range
        ? body.subarray(
            options.range.offset,
            options.range.offset + options.range.length,
          )
        : body;
      return {
        size: body.length,
        version: "fixture-v1",
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
    },
  };
  const service = new api.IntakeService({
    repository: repo,
    storage: f.storage,
    parser: {
      async parse(_bytes, _filename, options) {
        const first = options?.pageRange?.first ?? 1;
        const last = options?.pageRange?.last ?? 2;
        const pages = [];
        for (let page = first; page <= last; page += 1)
          pages.push({ page, text: page === 1 ? "甲" : "乙", unit: "page" });
        return {
          mediaType: "application/pdf",
          sourceUnit: "page",
          pages,
          pageCount: 2,
          warnings: [],
        };
      },
    },
    largeOriginalStorage: new api.R2LargeUploadStorage(bucket),
    largePdfRangeRenderer: {
      async render(_reader, page) {
        rendered.push(page);
        return {
          page,
          pageCount: 2,
          bytes: Uint8Array.of(9),
          sha256: "d".repeat(64),
          mediaType: "image/jpeg",
        };
      },
      async renderPages(reader, pages, signal, onRendered) {
        const collected = [];
        for (const page of pages) {
          const visual = await this.render(reader, page, signal);
          await onRendered?.(visual);
          collected.push(visual);
        }
        return collected;
      },
    },
    provider: { mode: "synthetic", provider: "deepseek" },
    validator: api.draftValidator,
    tasks: {},
    autoDraft: true,
    requestDrivenIntake: true,
  });
  return {
    f,
    repo,
    service,
    record,
    kept,
    reserved,
    rendered,
    formalImage,
    quotedId,
    attemptId,
    receipt,
  };
}

async function enqueueWithoutExercises(f, record) {
  const accepted = await f.call(ALICE, "/intake/enqueue", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: record.status.intakeId,
      expectedRevision: record.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: false },
    },
  });
  assert.equal(accepted.status, 200, await accepted.clone().text());
}

function assertCharged(saved) {
  assert.equal(saved.largePdfPreparation.images.length, 1);
  assert.equal(saved.largePdfPreparation.images[0].byteLength, LIMIT / 2);
  assert.equal(saved.largePdfPreparation.reservations.length, 1);
  assert.equal(saved.largePdfPreparation.reservations[0].byteLength, LIMIT / 2);
}

test("archiving complete text keeps the derived-image manifest", async (t) => {
  const seeded = await seedGenerateExercisesSwitch(t, {
    complete: true,
    withImages: true,
  });
  const { f, repo, service, record, kept, reserved, rendered } = seeded;
  const before = await repo.load(record.status.intakeId);
  const sneaky = structuredClone(before);
  delete sneaky.largePdfPreparation;
  sneaky.touchedAt = new Date().toISOString();
  sneaky.autoProcess.stage = "archive";
  await assert.rejects(
    () => repo.compareAutomatic(before, sneaky),
    (error) => error.status === 422,
  );
  assertCharged(await repo.load(record.status.intakeId));
  await enqueueWithoutExercises(f, record);
  const queued = await repo.load(record.status.intakeId);
  assert.equal(queued.autoProcess.generateExercises, false);
  assertCharged(queued);
  for (let turn = 0; turn < 3; turn += 1) {
    await api.runAutomaticUploads(repo, service, false, false, {
      ownerId: ALICE,
      intakeId: record.status.intakeId,
    });
    const saved = await repo.load(record.status.intakeId);
    assertCharged(saved);
    assert.equal(await repo.largePdfDerivedCapacity(ALICE, 1), false);
    if (saved.autoProcess.state === "needs_review") break;
  }
  const archived = await repo.load(record.status.intakeId);
  assertCharged(archived);
  assert.equal(archived.status.state, "awaiting_confirmation");
  assert.equal(archived.autoProcess.state, "needs_review");
  assert.equal(archived.autoProcess.generateExercises, false);
  assert.equal(archived.status.modelJob, undefined);
  assert.ok(archived.draft);
  assert.deepEqual(rendered, []);
  assert.ok(await f.storage.get(kept.privateRef));
  assert.ok(await f.storage.get(reserved.privateRef));
  assert.ok(await f.storage.get(record.original.privateStorageKey));
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_model_calls WHERE intake_id=?",
      )
        .bind(record.status.intakeId)
        .first()
    ).n,
    0,
  );
  const dropping = structuredClone(archived);
  delete dropping.largePdfPreparation;
  dropping.status.revision = crypto.randomUUID();
  dropping.touchedAt = new Date().toISOString();
  const [dropped, cancelled] = await Promise.all([
    repo.change(archived, dropping).then(
      (ok) => ok,
      () => false,
    ),
    f.call(ALICE, "/intake/cancel", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: record.status.intakeId,
        expectedRevision: archived.status.revision,
      },
    }),
  ]);
  assert.equal(dropped, false);
  assert.equal(cancelled.status, 200, await cancelled.clone().text());
  const afterCancel = await repo.load(record.status.intakeId);
  assert.equal(afterCancel.status.state, "cancelled");
  assert.equal(afterCancel.largePdfPreparation, undefined);
  assert.equal(await f.storage.get(kept.privateRef), null);
  assert.equal(await f.storage.get(reserved.privateRef), null);
  assert.ok(await f.storage.get(seeded.formalImage.privateRef));
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(kept.artifactId)
        .first()
    ).state,
    "reclaimed",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(reserved.artifactId)
        .first()
    ).state,
    "reclaimed",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(seeded.formalImage.artifactId)
        .first()
    ).state,
    "formal",
  );
  const call = await f.DB.prepare(
    "SELECT state,payload FROM material_model_calls WHERE attempt_id=?",
  )
    .bind(seeded.attemptId)
    .first();
  assert.equal(call.state, "unknown");
  assert.equal(call.payload, seeded.receipt);
  assert.equal(await repo.largePdfDerivedCapacity(ALICE, 1), true);
});

test("continuing incomplete text keeps the derived-image manifest", async (t) => {
  const seeded = await seedGenerateExercisesSwitch(t, {
    complete: false,
    withImages: true,
  });
  const { f, repo, service, record, kept, reserved, rendered } = seeded;
  await enqueueWithoutExercises(f, record);
  const queued = await repo.load(record.status.intakeId);
  assert.equal(queued.autoProcess.generateExercises, false);
  assertCharged(queued);
  for (let turn = 0; turn < 3; turn += 1) {
    await api.runAutomaticUploads(repo, service, false, false, {
      ownerId: ALICE,
      intakeId: record.status.intakeId,
    });
    const saved = await repo.load(record.status.intakeId);
    assertCharged(saved);
    assert.equal(await repo.largePdfDerivedCapacity(ALICE, 1), false);
    assert.equal(saved.status.modelJob, undefined);
    if (saved.autoProcess.state === "needs_review") break;
  }
  const archived = await repo.load(record.status.intakeId);
  assertCharged(archived);
  assert.equal(archived.autoProcess.generateExercises, false);
  assert.equal(archived.autoProcess.state, "needs_review");
  assert.notEqual(archived.status.state, "failed");
  assert.deepEqual(rendered, []);
  assert.ok(await f.storage.get(kept.privateRef));
  assert.ok(await f.storage.get(reserved.privateRef));
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(kept.artifactId)
        .first()
    ).state,
    "temporary",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(reserved.artifactId)
        .first()
    ).state,
    "pending",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_model_calls WHERE intake_id=?",
      )
        .bind(record.status.intakeId)
        .first()
    ).n,
    0,
  );
  const storage = trackingStorage(f, {
    async beforeRemove(key) {
      if (key === reserved.privateRef) throw new Error("remove failed");
    },
  });
  await localService(repo, storage).reclaim(false);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(reserved.artifactId)
        .first()
    ).state,
    "cleanup_pending",
  );
  assert.ok(await f.storage.get(reserved.privateRef));
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(kept.artifactId)
        .first()
    ).state,
    "temporary",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
      )
        .bind(seeded.formalImage.artifactId)
        .first()
    ).state,
    "formal",
  );
  assertCharged(await repo.load(record.status.intakeId));
  assert.equal(await repo.largePdfDerivedCapacity(ALICE, 1), false);
});

test("plain text without images still archives without a manifest", async (t) => {
  const { f, repo, service, record, rendered } =
    await seedGenerateExercisesSwitch(t, {
      complete: true,
      withImages: false,
    });
  await enqueueWithoutExercises(f, record);
  assert.equal(
    (await repo.load(record.status.intakeId)).largePdfPreparation,
    undefined,
  );
  let saved;
  for (let turn = 0; turn < 3; turn += 1) {
    await api.runAutomaticUploads(repo, service, false, false, {
      ownerId: ALICE,
      intakeId: record.status.intakeId,
    });
    saved = await repo.load(record.status.intakeId);
    assert.equal(saved.largePdfPreparation, undefined);
    if (saved.autoProcess.state === "needs_review") break;
  }
  assert.equal(saved.largePdfPreparation, undefined);
  assert.equal(saved.autoProcess.generateExercises, false);
  assert.equal(saved.autoProcess.state, "needs_review");
  assert.equal(saved.status.state, "awaiting_confirmation");
  assert.equal(saved.status.modelJob, undefined);
  assert.deepEqual(rendered, []);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_model_calls WHERE intake_id=?",
      )
        .bind(record.status.intakeId)
        .first()
    ).n,
    0,
  );
});

test("derived image budget SQL avoids correlated artifact scans and uses 0023 covering index when applied", async (t) => {
  const f = await runtimeFixture(t, { api, runtime: "SQLite" });
  const repo = new api.IntakeRepository(f.DB, { largeUploads: true });
  const activeIntakeId = crypto.randomUUID();
  const reclaimedIntakeId = crypto.randomUUID();
  const activeImages = [];
  const reclaimedImages = [];
  for (let i = 1; i <= 40; i += 1) {
    const sha = i.toString(16).padStart(64, "0");
    activeImages.push(image(ALICE, activeIntakeId, i, 1000, sha));
    reclaimedImages.push(image(ALICE, reclaimedIntakeId, i, 5000, sha));
  }
  const activeRecord = manifest(
    ALICE,
    activeIntakeId,
    "parsing",
    LIVE,
    activeImages,
  );
  const reclaimedRecord = manifest(
    ALICE,
    reclaimedIntakeId,
    "cancelled",
    EXPIRED,
    reclaimedImages,
  );
  await insertIntake(f, activeRecord);
  await insertIntake(f, reclaimedRecord);
  for (const img of activeImages) {
    await insertArtifact(f, img, activeRecord, "temporary");
  }
  for (const img of reclaimedImages) {
    await insertArtifact(f, img, reclaimedRecord, "reclaimed");
  }
  // Exact boundary check: 40 active * 1000 = 40,000 bytes; 40 reclaimed = 0.
  assert.equal(await repo.largePdfDerivedCapacity(ALICE, 250_000), true);
  const repoSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, "../cloud/intake/repository.ts"),
    "utf8",
  );
  const budgetMatch = repoSrc.match(
    /const derivedImageBudgetSumSql = `([\s\S]*?)`;/,
  );
  assert.ok(budgetMatch);
  const budgetSql = `SELECT (${budgetMatch[1]}) AS bytes`;
  const beforeSum = await f.DB.prepare(budgetSql).bind(ALICE).first();
  assert.equal(beforeSum.bytes, 40_000);
  const planWithoutIndex = (
    await f.DB.prepare(`EXPLAIN QUERY PLAN ${budgetSql}`).bind(ALICE).all()
  ).results.map((r) => r.detail);
  assert.ok(
    planWithoutIndex.some((line) =>
      line.includes("MATERIALIZE reclaimed_refs"),
    ),
    `expected reclaimed_refs to be materialized once, got: ${planWithoutIndex.join(" | ")}`,
  );
  assert.ok(
    planWithoutIndex.some((line) => line.includes("MATERIALIZE owner_prep")),
    `expected owner_prep to be materialized once, got: ${planWithoutIndex.join(" | ")}`,
  );
  // Apply additive 0023 index migration and verify covering index usage + identical sum.
  const migrationSql = fs
    .readFileSync(
      path.resolve(
        import.meta.dirname,
        "../cloud/migrations/0023-material-artifacts-owner-ref-index.sql",
      ),
      "utf8",
    )
    .replace(/^--.*$/gm, "")
    .trim();
  await f.run(migrationSql);
  const afterSum = await f.DB.prepare(budgetSql).bind(ALICE).first();
  assert.equal(afterSum.bytes, 40_000);
  const planWithIndex = (
    await f.DB.prepare(`EXPLAIN QUERY PLAN ${budgetSql}`).bind(ALICE).all()
  ).results.map((r) => r.detail);
  assert.ok(
    planWithIndex.some((line) =>
      line.includes("COVERING INDEX material_artifacts_owner_ref_state"),
    ),
    `expected covering index material_artifacts_owner_ref_state, got: ${planWithIndex.join(" | ")}`,
  );
  // Verify CAS guard does not push artifact EXISTS before LEFT JOIN next_charged.
  const casMatch = repoSrc.match(
    /const retainedDerivedManifestSql = `([\s\S]*?)`;/,
  );
  assert.ok(casMatch);
  const casSql = `UPDATE material_intakes SET state=?,revision=?,attempt=?,retention_until=?,payload=? WHERE intake_id=? AND owner_id=? AND revision=? AND attempt=? AND state=? AND COALESCE(json_extract(payload,'$.autoProcess'),'null')=? AND ${casMatch[1]}`;
  const casPlan = (
    await f.DB.prepare(`EXPLAIN QUERY PLAN ${casSql}`)
      .bind(
        "parsing",
        "r2",
        1,
        LIVE,
        "{}",
        activeIntakeId,
        ALICE,
        "r1",
        1,
        "parsing",
        "null",
        "{}",
        "{}",
        ALICE,
        ALICE,
        "{}",
        "{}",
      )
      .all()
  ).results.map((r) => r.detail);
  const joinIdx = casPlan.findIndex(
    (line) => line.includes("next_charged") && line.includes("LEFT-JOIN"),
  );
  const artifactIdx = casPlan.findIndex((line) =>
    line.includes("material_artifacts_owner_ref_state"),
  );
  assert.ok(
    joinIdx >= 0,
    `expected LEFT-JOIN on next_charged: ${casPlan.join(" | ")}`,
  );
  assert.ok(
    artifactIdx > joinIdx,
    `expected artifact lookup after LEFT-JOIN next_charged, got: ${casPlan.join(" | ")}`,
  );
});
