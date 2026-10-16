// Actual isolated D1/R2 and public multipart routes; synthetic files, no AI.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  ALICE,
  BOB,
  runtimeFixture,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { screenshotPng, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const VERSION = "unnc-stage2-v1";
const jpeg = Uint8Array.from([
  255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1,
  0, 0, 63, 0, 1, 255, 217,
]);
function exactEightMiBPng() {
  const original = screenshotPng();
  const chunk = new Uint8Array(8 * 1024 * 1024 - original.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, chunk.length - 12);
  chunk.set(new TextEncoder().encode("tEXt"), 4);
  chunk.fill(97, 8, chunk.length - 4);
  chunk[9] = 0;
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(chunk.length - 4, (crc ^ 0xffffffff) >>> 0);
  const result = new Uint8Array(8 * 1024 * 1024);
  result.set(original.subarray(0, -12));
  result.set(chunk, original.length - 12);
  result.set(original.subarray(-12), result.length - 12);
  return result;
}

async function fixture(t, hooks = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export {createWorkerDocumentParser} from "./lib/intake/worker-parsing.mjs";',
  });
  let bucket, modules;
  const counters = { puts: 0, deletes: 0, model: 0, writes: 0 };
  const captures = [];
  const realCreate = api.IntakeRepository.prototype.create;
  api.IntakeRepository.prototype.create = async function (...args) {
    captures.push(structuredClone(args));
    const commit = () => realCreate.apply(this, args);
    return hooks.create ? hooks.create(commit, ...args) : commit();
  };
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    r2Buckets: ["ORIGINALS"],
    runtimeOptions: { requestDrivenIntake: true },
    parser: api.createWorkerDocumentParser({ deferImageRecognition: true }),
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        counters.model++;
        throw new Error("Model forbidden in artifact test");
      },
    },
    async beforeRuntime({ DB, run }) {
      for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
        await run(sql);
      const prepare = DB.prepare;
      DB.prepare = (sql) => {
        if (/^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql)) counters.writes++;
        return prepare(sql);
      };
    },
    extendModules(ports, options, { DB, api }) {
      modules = api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
        storage: {
          async put(key, bytes) {
            counters.puts++;
            await hooks.put?.(key, bytes, counters.puts);
            await bucket.put(key, bytes);
          },
          async get(key) {
            const object = await bucket.get(key);
            return object ? new Uint8Array(await object.arrayBuffer()) : null;
          },
          async remove(key) {
            counters.deletes++;
            await hooks.remove?.(key);
            await bucket.delete(key);
          },
        },
      });
      return modules;
    },
  });
  bucket = f.r2.ORIGINALS;
  const repo = new api.IntakeRepository(f.DB);
  const upload = async (images, operationId = crypto.randomUUID()) => {
    const form = new FormData();
    form.set("contractVersion", VERSION);
    form.set("operationId", operationId);
    form.set("filename", "synthetic-scan.pdf");
    form.set("file", new Blob([textPdf("")]), "synthetic-scan.pdf");
    images.forEach((bytes, index) =>
      form.set(`image${index + 1}`, new Blob([bytes]), `page-${index + 1}.png`),
    );
    return f.call(ALICE, "/intake/upload", { method: "POST", form });
  };
  return { ...f, repo, bucket, modules, counters, captures, upload };
}

async function rows(f, table) {
  return (await f.DB.prepare(`SELECT * FROM ${table}`).all()).results;
}
async function snapshot(f) {
  return {
    tables: await Promise.all(
      [
        "material_intakes",
        "material_originals",
        "material_intake_operations",
        "material_intake_artifacts",
        "material_upload_receipts",
        "material_model_calls",
        "ai_daily_usage",
      ].map(async (table) => [table, await rows(f, table)]),
    ),
    keys: (await f.bucket.list()).objects.map((object) => object.key).sort(),
  };
}
async function pending(f) {
  const intakeId = crypto.randomUUID(),
    originalId = crypto.randomUUID();
  const stamp = new Date().toISOString();
  const record = {
    ownerId: ALICE,
    filename: "synthetic-scan.pdf",
    original: {
      originalId,
      ownerId: ALICE,
      serverSha256: await f.api.bytesHash(textPdf("")),
      privateStorageKey: `original/${ALICE}/${originalId}`,
    },
    byteLength: textPdf("").length,
    images: await Promise.all(
      [screenshotPng(), jpeg].map(async (bytes) => ({
        sha256: await f.api.bytesHash(bytes),
        byteLength: bytes.length,
        mediaType: bytes === jpeg ? "image/jpeg" : "image/png",
      })),
    ),
    uploadByteLength: textPdf("").length + screenshotPng().length + jpeg.length,
    pages: [],
    parsedRevision: null,
    draft: null,
    touchedAt: stamp,
    uploadedAt: stamp,
    parseAttempts: 0,
    workDeadline: null,
    status: {
      contractVersion: VERSION,
      intakeId,
      revision: crypto.randomUUID(),
      state: "staged",
      attempt: 0,
      receipt: null,
      document: {
        mediaType: "application/pdf",
        sourceUnit: "page",
        unitCount: null,
      },
      draft: null,
      failure: null,
      retentionUntil: new Date(Date.now() + 86400000).toISOString(),
    },
  };
  const operation = {
    actorId: ALICE,
    route: "/intake/upload",
    operationId: crypto.randomUUID(),
    requestHash: await f.api.requestHash(record),
    state: "complete",
    receipt: record.status,
  };
  await f.repo.stageArtifact(record);
  const handles = [];
  for (let page = 1; page <= record.images.length; page++)
    handles.push(await f.repo.stageVisualUploadArtifact(record, page));
  return { record, operation, handles };
}

test("scanned PDF exact 8 MiB visual upload links native D1 intents only after all native R2 bytes exist; parse stays model-free", async (t) => {
  const f = await fixture(t, {
    async create(commit, record, _op, handles) {
      const artifacts = await rows(f, "material_intake_artifacts");
      assert.equal(artifacts.length, 2);
      assert.ok(
        artifacts.every((a) => a.intake_id === null && a.state === "pending"),
      );
      assert.equal((await rows(f, "material_intakes")).length, 0);
      assert.equal(handles.length, 1);
      assert.equal((await f.bucket.list()).objects.length, 2);
      assert.equal(
        (await f.bucket.get(record.original.privateStorageKey)).size,
        record.byteLength,
      );
      return commit();
    },
  });
  const response = await f.upload([exactEightMiBPng()]);
  assert.equal(response.status, 200, await response.clone().text());
  const status = await response.json();
  const artifacts = await rows(f, "material_intake_artifacts");
  assert.ok(
    artifacts.every(
      (a) => a.intake_id === status.intakeId && a.state === "temporary",
    ),
  );
  const parsed = await f.call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: VERSION,
      operationId: crypto.randomUUID(),
      intakeId: status.intakeId,
      expectedRevision: status.revision,
    },
  });
  assert.equal(parsed.status, 200, await parsed.clone().text());
  const value = await parsed.json();
  assert.equal(value.state, "awaiting_confirmation");
  assert.equal(value.document.visualPageCount, 1);
  assert.equal(f.counters.model, 0);
  assert.equal((await rows(f, "ai_daily_usage")).length, 0);
});

test("partial R2 failure leaves every visual byte indexed and nullable, recoverable by the existing orphan claim", async (t) => {
  const f = await fixture(t, {
    put(_key, _bytes, count) {
      if (count === 2) throw new Error("Synthetic second R2 put failed");
    },
  });
  const response = await f.upload([screenshotPng(), jpeg]);
  assert.equal(response.status, 503);
  assert.equal((await rows(f, "material_intakes")).length, 0);
  assert.equal((await rows(f, "material_originals")).length, 0);
  assert.equal((await rows(f, "material_intake_operations")).length, 0);
  const artifacts = await rows(f, "material_intake_artifacts");
  const visuals = artifacts.filter((a) => a.private_ref.startsWith("visual/"));
  assert.equal(visuals.length, 2);
  assert.ok(
    visuals.every((a) => a.intake_id === null && a.state === "pending"),
  );
  const objects = (await f.bucket.list()).objects;
  assert.equal(objects.length, 1);
  assert.ok(visuals.some((a) => a.private_ref === objects[0].key));
  for (const artifact of visuals) {
    assert.equal(
      await f.repo.claimOrphanArtifact(
        artifact.artifact_id,
        artifact.private_ref,
        "2099-01-01T00:00:00.000Z",
      ),
      true,
    );
    await f.bucket.delete(artifact.private_ref);
    await f.repo.markArtifactReclaimed(artifact.artifact_id);
  }
  assert.equal((await f.bucket.list()).objects.length, 0);
  assert.equal(f.counters.model, 0);
  assert.equal((await rows(f, "ai_daily_usage")).length, 0);
});

test("committed D1 response loss and exact upload replay reuse the same receipt without new D1 writes or R2 puts", async (t) => {
  const f = await fixture(t, {
    async create(commit) {
      await commit();
      throw new Error("Synthetic committed response lost");
    },
  });
  const operationId = crypto.randomUUID();
  const first = await f.upload([screenshotPng()], operationId);
  assert.equal(first.status, 200, await first.clone().text());
  const status = await first.json();
  const before = await snapshot(f),
    counters = { ...f.counters };
  const replay = await f.upload([screenshotPng()], operationId);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), status);
  assert.deepEqual(await snapshot(f), before);
  assert.deepEqual(f.counters, counters);
});

test("unknown create and failed operation read preserve pending or committed visual and original bytes without deleting", async (t) => {
  for (const committed of [false, true]) {
    let unreadable = false;
    const f = await fixture(t, {
      async create(commit) {
        if (committed) await commit();
        unreadable = true;
        throw new Error("Synthetic unknown create result");
      },
    });
    const prepare = f.DB.prepare;
    f.DB.prepare = (sql) => {
      if (
        unreadable &&
        /^\s*SELECT\b/i.test(sql) &&
        /\bFROM\s+material_intake_operations\b/i.test(sql)
      )
        throw new Error("Synthetic operation read unavailable");
      return prepare(sql);
    };
    const operationId = crypto.randomUUID();
    const response = await f.upload([screenshotPng()], operationId);
    assert.equal(response.status, 503);
    unreadable = false;
    const artifacts = await rows(f, "material_intake_artifacts");
    const keys = (await f.bucket.list()).objects.map((object) => object.key);
    assert.equal(artifacts.length, 2);
    assert.equal(keys.length, 2);
    assert.ok(artifacts.every((a) => keys.includes(a.private_ref)));
    assert.ok(
      artifacts.every(
        (a) =>
          a.state === (committed ? "temporary" : "pending") &&
          (committed ? a.intake_id !== null : a.intake_id === null),
      ),
    );
    assert.equal((await rows(f, "material_intakes")).length, Number(committed));
    assert.equal(f.counters.deletes, 0);
    assert.equal(f.counters.model, 0);
    if (committed) {
      const before = await snapshot(f),
        counters = { ...f.counters };
      const replay = await f.upload([screenshotPng()], operationId);
      assert.equal(replay.status, 200);
      assert.deepEqual(await snapshot(f), before);
      assert.deepEqual(f.counters, counters);
    }
  }
});

test("simultaneous same-operation uploads elect one native D1 winner and never delete its R2 bytes", async (t) => {
  let arrivals = 0,
    release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const removed = [];
  const f = await fixture(t, {
    async create(commit) {
      if (++arrivals === 2) release();
      await gate;
      return commit();
    },
    remove(key) {
      removed.push(key);
    },
  });
  const operationId = crypto.randomUUID();
  const responses = await Promise.all([
    f.upload([screenshotPng()], operationId),
    f.upload([screenshotPng()], operationId),
  ]);
  for (const response of responses)
    assert.equal(response.status, 200, await response.clone().text());
  const statuses = await Promise.all(
    responses.map((response) => response.json()),
  );
  const winnerId = statuses[0].intakeId;
  assert.equal(statuses[1].intakeId, winnerId);
  for (const table of [
    "material_intakes",
    "material_originals",
    "material_intake_operations",
  ])
    assert.equal((await rows(f, table)).length, 1, table);
  const winner = f.captures.find(
    ([record]) => record.status.intakeId === winnerId,
  );
  const loser = f.captures.find(
    ([record]) => record.status.intakeId !== winnerId,
  );
  assert.deepEqual(removed, [loser[0].original.privateStorageKey]);
  const keys = (await f.bucket.list()).objects.map((object) => object.key);
  assert.ok(keys.includes(winner[0].original.privateStorageKey));
  assert.ok(keys.includes(winner[2][0].privateRef));
  assert.ok(keys.includes(loser[2][0].privateRef));
  const artifacts = await rows(f, "material_intake_artifacts");
  const losingVisual = artifacts.find(
    (a) => a.artifact_id === loser[2][0].artifactId,
  );
  assert.equal(losingVisual.intake_id, null);
  assert.equal(losingVisual.state, "pending");
  assert.ok(keys.every((key) => artifacts.some((a) => a.private_ref === key)));
  assert.equal(f.counters.model, 0);
  assert.equal((await rows(f, "ai_daily_usage")).length, 0);
});

test("cleanup wins fence the whole create; a committed create prevents uncreated-upload cleanup", async (t) => {
  const f = await fixture(t);
  for (const winner of ["original_cleanup", "visual_cleanup", "create"]) {
    const { record, operation, handles } = await pending(f);
    if (winner === "create") {
      await f.repo.create(record, operation, handles);
      const before = await snapshot(f);
      assert.equal(await f.repo.claimUncreatedUpload(record), false);
      assert.deepEqual(await snapshot(f), before);
    } else {
      assert.equal(
        winner === "original_cleanup"
          ? await f.repo.claimUncreatedUpload(record)
          : await f.repo.claimOrphanArtifact(
              handles[0].artifactId,
              handles[0].privateRef,
              "2099-01-01T00:00:00.000Z",
            ),
        true,
      );
      const before = await snapshot(f);
      await assert.rejects(f.repo.create(record, operation, handles));
      assert.deepEqual(await snapshot(f), before);
      assert.equal(await f.repo.load(record.status.intakeId), null);
    }
  }
});

test("wrong artifact ownership, reference, state, retention, handles or image manifest abort all native D1 create writes", async (t) => {
  const f = await fixture(t);
  const cases = {
    owner: (r, h) =>
      f.run(
        "UPDATE material_intake_artifacts SET owner_id=? WHERE artifact_id=?",
        BOB,
        h[0].artifactId,
      ),
    reference: (r, h) =>
      f.run(
        "UPDATE material_intake_artifacts SET private_ref=? WHERE artifact_id=?",
        `visual/${BOB}/${r.status.intakeId}/1`,
        h[0].artifactId,
      ),
    state: (r, h) =>
      f.run(
        "UPDATE material_intake_artifacts SET state='cleanup_pending' WHERE artifact_id=?",
        h[0].artifactId,
      ),
    formal: (r, h) =>
      f.run(
        "UPDATE material_intake_artifacts SET state='formal',formal_ref='synthetic-held' WHERE artifact_id=?",
        h[0].artifactId,
      ),
    retention: (r, h) =>
      f.run(
        "UPDATE material_intake_artifacts SET retention_until='2000-01-01T00:00:00.000Z' WHERE artifact_id=?",
        h[0].artifactId,
      ),
    hash: (r) => {
      r.images[0].sha256 = "a".repeat(64);
    },
    bytes: (r) => {
      r.images[0].byteLength++;
    },
    media: (r) => {
      r.images[0].mediaType = "image/jpeg";
    },
    order: (r) => {
      r.images.reverse();
    },
    missing: (r, h) => {
      r.images.pop();
      h.pop();
    },
    handle: (r, h) => {
      h[0].artifactId = crypto.randomUUID();
    },
    duplicate: (r, h) => {
      h[1] = { ...h[0] };
    },
    extra: (r) =>
      f.run(
        "INSERT INTO material_intake_artifacts VALUES(?,NULL,?,?,?,'pending',NULL)",
        crypto.randomUUID(),
        r.ownerId,
        `visual/${r.ownerId}/${r.status.intakeId}/3`,
        r.status.retentionUntil,
      ),
  };
  for (const [name, alter] of Object.entries(cases)) {
    const { record, operation, handles } = await pending(f);
    await alter(record, handles);
    const before = await snapshot(f);
    await assert.rejects(f.repo.create(record, operation, handles), name);
    assert.deepEqual(await snapshot(f), before, name);
    assert.equal(await f.repo.load(record.status.intakeId), null, name);
  }
  assert.equal(f.counters.model, 0);
  assert.equal(f.counters.puts, 0);
});
