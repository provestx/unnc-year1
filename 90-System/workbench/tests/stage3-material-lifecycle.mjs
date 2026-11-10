// Actual SQLite and Miniflare D1 transactions, trusted synthetic sessions and
// synthetic private bytes. No external provider or physical cleanup exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { textPdf, COURSE_ID } from "./fixtures/stage2-dataset.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const app = path.resolve(import.meta.dirname, "..");
async function fixture(
  t,
  runtime = "SQLite",
  { other = true, ownCount = 2 } = {},
) {
  const api = await stage2Api(t);
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-material-lifecycle-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  await build({
    stdin: {
      contents:
        'export * from "./cloud/materials/lifecycle.ts"; export * from "./lib/materials/lifecycle.ts";',
      resolveDir: app,
      loader: "ts",
    },
    outfile: path.join(temp, "lifecycle.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const lifecycleApi = await import(
    pathToFileURL(path.join(temp, "lifecycle.mjs"))
  );
  const f = await runtimeFixture(t, { api, runtime });
  // Test setup must use the canonical migration DDL, not prose examples.
  const ddl = stage3SchemaPlan(
    "0010-owner-material-lifecycle.sql",
  ).statements.filter((sql) =>
    /^CREATE (?:TABLE|INDEX) IF NOT EXISTS material_(?:lifecycle|receipts_version_scope)/.test(
      sql,
    ),
  );
  assert.equal(ddl.length, 5, "both lifecycle tables and all three indexes");
  for (const sql of ddl) await f.run(sql);
  await f.run(
    "CREATE TABLE IF NOT EXISTS account_lifecycle(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),state TEXT NOT NULL CHECK(state IN ('active','deactivated')),revision TEXT NOT NULL,updated_at TEXT NOT NULL)",
  );
  const materialVersionId = crypto.randomUUID();
  const versionRevision = "synthetic-version-1";
  const bytes = textPdf("SYNTHETIC_PRIVATE_NOTES");
  const hash = await api.bytesHash(bytes);
  const cleanBytes = textPdf("SYNTHETIC_INDEPENDENT_CLEAN");
  const cleanHash = await api.bytesHash(cleanBytes);
  const cleanRef = `clean/${materialVersionId}/${versionRevision}/1/${cleanHash}`;
  const version = {
    materialId: crypto.randomUUID(),
    materialVersionId,
    courseId: COURSE_ID,
    serverSha256: hash,
    canonicalSha256: cleanHash,
    byteLength: bytes.byteLength,
    mediaType: "application/pdf",
    sourceUnit: "page",
    pageCount: 1,
    revision: versionRevision,
  };
  const storedVersion = {
    version,
    title: "Synthetic private material",
    initial: null,
    manifest: {
      materialVersionId,
      revision: versionRevision,
      sanitizerVersion: "synthetic-independent",
      state: "ready",
      pages: [{ page: 1, state: "verified", cleanRef, reason: null }],
    },
  };
  await f.run(
    "INSERT INTO material_versions VALUES(?,?,?,?,?,?)",
    materialVersionId,
    version.materialId,
    COURSE_ID,
    hash,
    versionRevision,
    JSON.stringify(storedVersion),
  );
  const receipts = [];
  const originalRefs = new Map();
  for (const ownerId of [
    ...Array(ownCount).fill(ALICE),
    ...(other ? [BOB] : []),
  ]) {
    const originalId = crypto.randomUUID();
    const intakeId = crypto.randomUUID();
    const privateStorageKey = `synthetic-private/${ownerId}/${originalId}`;
    const original = {
      original: { originalId, ownerId, serverSha256: hash, privateStorageKey },
      intakeId,
      mediaType: "application/pdf",
      revision: "synthetic-original-1",
    };
    const receipt = {
      receiptId: crypto.randomUUID(),
      intakeId,
      accountId: ownerId,
      serverSha256: hash,
      byteLength: bytes.byteLength,
      originalId,
      verifiedAt: new Date(Date.now() - 10000).toISOString(),
      materialVersionId,
      committedAt: new Date(Date.now() - 9000).toISOString(),
      revokedAt: null,
    };
    await f.run(
      "INSERT INTO material_originals VALUES(?,?,?,?,?)",
      originalId,
      ownerId,
      intakeId,
      original.revision,
      JSON.stringify(original),
    );
    await f.run(
      "INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,?,?,?)",
      receipt.receiptId,
      ownerId,
      intakeId,
      originalId,
      materialVersionId,
      receipt.committedAt,
      null,
      JSON.stringify(receipt),
    );
    f.objects.set(privateStorageKey, bytes.slice());
    receipts.push(receipt);
    originalRefs.set(originalId, privateStorageKey);
  }
  f.objects.set(cleanRef, cleanBytes.slice());
  await f.run(
    "INSERT INTO material_initial_questions VALUES(?,?,?)",
    materialVersionId,
    "synthetic-question-1",
    JSON.stringify({ marker: "SYNTHETIC_INITIAL_RETAINED" }),
  );
  await f.run(
    "INSERT INTO material_contributors VALUES(?,?,?,?,?)",
    materialVersionId,
    ALICE,
    receipts[0].receiptId,
    receipts[0].committedAt,
    "Alice_Demo",
  );
  const identity = f.instance.access.identity;
  const principal = await identity.resolve(await f.request(ALICE, "/me"));
  const bob = await identity.resolve(await f.request(BOB, "/me"));
  let now = new Date();
  const service = new lifecycleApi.MaterialLifecycleService({
    db: f.DB,
    identity,
    storage: f.storage,
    now: () => new Date(now),
  });
  const mutation = (expectedRevision = null) => ({
    operationId: crypto.randomUUID(),
    materialVersionId,
    expectedRevision,
  });
  return {
    ...f,
    ...lifecycleApi,
    service,
    principal,
    bob,
    mutation,
    receipts,
    originalRefs,
    materialVersionId,
    cleanRef,
    clock(value) {
      now = new Date(value);
    },
  };
}
async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => error.code === code, code);
}
async function rows(f) {
  return (
    await f.DB.prepare(
      "SELECT receipt_id,owner_id,revoked_at,payload FROM material_upload_receipts ORDER BY receipt_id",
    ).all()
  ).results;
}

async function internalLifecycle(f) {
  const row = await f.DB.prepare(
    "SELECT payload FROM material_lifecycle WHERE owner_id=? AND version_id=?",
  )
    .bind(ALICE, f.materialVersionId)
    .first();
  return JSON.parse(row.payload);
}

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: competing withdrawals from the same revision have exactly one complete winner`, async (t) => {
    const f = await fixture(t, runtime);
    const batch = f.DB.batch.bind(f.DB);
    let waiting;
    let calls = 0;
    const rendezvous = new Promise((resolve) => {
      waiting = resolve;
    });
    f.DB.batch = async (statements) => {
      calls++;
      if (calls === 1) await rendezvous;
      else if (calls === 2) waiting();
      return batch(statements);
    };
    const result = await Promise.allSettled([
      f.service.withdraw(f.principal, f.mutation()),
      f.service.withdraw(f.principal, f.mutation()),
    ]);
    assert.equal(result.filter((r) => r.status === "fulfilled").length, 1);
    const failed = result.find((r) => r.status === "rejected");
    assert.equal(failed.reason.code, "REVISION_CONFLICT");
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_lifecycle_operations",
        ).first()
      ).n,
      1,
    );
    assert.equal(
      (await rows(f)).filter(
        (r) => r.owner_id === ALICE && r.revoked_at !== null,
      ).length,
      2,
    );
  });

  test(`${runtime}: all duplicate own receipts withdraw atomically, others retain clean/initial; only exact tombstone restores`, async (t) => {
    const f = await fixture(t, runtime);
    const before = await rows(f);
    const objects = [...f.objects].map(([key, bytes]) => [
      key,
      Buffer.from(bytes).toString("hex"),
    ]);
    const input = f.mutation();
    const saved = await f.service.withdraw(f.principal, input);
    assert.equal(saved.action, "withdraw");
    assert.equal(
      saved.requestHash,
      await f.materialLifecycleRequestHash(ALICE, "withdraw", input),
    );
    assert.equal((await internalLifecycle(f)).otherActiveReferences, 0);
    assert.equal((await internalLifecycle(f)).sharedMaterial, "retain");
    assert.equal(saved.material.receiptIds.length, 2);
    assert.equal((await f.service.listTrash(f.principal)).length, 1);
    assert.deepEqual(await f.service.listTrash(f.bob), []);
    const after = await rows(f);
    assert.equal(
      after.filter((r) => r.owner_id === ALICE && r.revoked_at !== null).length,
      2,
    );
    assert.deepEqual(
      after.filter((r) => r.owner_id === BOB),
      before.filter((r) => r.owner_id === BOB),
    );
    assert.deepEqual(
      [...f.objects].map(([key, bytes]) => [
        key,
        Buffer.from(bytes).toString("hex"),
      ]),
      objects,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_initial_questions",
        ).first()
      ).n,
      1,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_contributors",
        ).first()
      ).n,
      1,
    );
    assert.equal(JSON.stringify(saved).includes("synthetic-private/"), false);
    const eligibility = await f.call(ALICE, "/materials/eligibility", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        materialVersionId: f.materialVersionId,
      },
    });
    assert.equal(eligibility.status, 404);
    assert.equal(
      (
        await f.call(
          BOB,
          `/materials/clean-page?materialVersionId=${f.materialVersionId}&page=1`,
        )
      ).status,
      404,
    );
    const restored = await f.service.restore(
      f.principal,
      f.mutation(saved.material.revision),
    );
    assert.equal(restored.material.state, "active");
    assert.equal(restored.material.canRestore, false);
    assert.equal(
      (await rows(f)).filter(
        (r) => r.owner_id === ALICE && r.revoked_at !== null,
      ).length,
      0,
    );
    assert.deepEqual(await f.service.listTrash(f.principal), []);
  });

  test(`${runtime}: lost commit response replays same operation; changed input/action and stale revision never overwrite`, async (t) => {
    const f = await fixture(t, runtime, { other: false });
    const batch = f.DB.batch.bind(f.DB);
    let lost = false;
    f.DB.batch = async (statements) => {
      const result = await batch(statements);
      if (
        !lost &&
        statements.some((s) =>
          /INSERT INTO material_lifecycle_operations/.test(
            s.query ?? s.toString(),
          ),
        )
      ) {
        lost = true;
        throw Error("Synthetic response lost after commit");
      }
      return result;
    };
    // Miniflare prepared statements do not expose SQL; a one-shot wrapper
    // after setup simulates the same delivery fault without altering SQL.
    if (runtime === "D1")
      f.DB.batch = async (statements) => {
        const result = await batch(statements);
        if (!lost) {
          lost = true;
          throw Error("Synthetic response lost after commit");
        }
        return result;
      };
    const input = f.mutation();
    const saved = await f.service.withdraw(f.principal, input);
    assert.equal(lost, true);
    assert.equal((await internalLifecycle(f)).sharedMaterial, "retain");
    assert.equal((await internalLifecycle(f)).otherActiveReferences, 0);
    assert.deepEqual(await f.service.withdraw(f.principal, input), saved);
    await expectCode(
      f.service.withdraw(f.principal, {
        ...input,
        expectedRevision: saved.material.revision,
      }),
      "IDEMPOTENCY_CONFLICT",
    );
    await expectCode(
      f.service.restore(f.principal, input),
      "IDEMPOTENCY_CONFLICT",
    );
    await expectCode(
      f.service.restore(f.principal, f.mutation()),
      "REVISION_CONFLICT",
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_lifecycle_operations",
        ).first()
      ).n,
      1,
    );
  });

  test(`${runtime}: a failing transaction fence rolls back receipt changes, tombstone and operation; session deletion before batch denies`, async (t) => {
    const f = await fixture(t, runtime);
    const before = await rows(f);
    const batch = f.DB.batch.bind(f.DB);
    let fault = true;
    f.DB.batch = async (statements) => {
      if (fault) {
        fault = false;
        const at = Math.max(1, statements.length - 1);
        return batch([
          ...statements.slice(0, at),
          f.DB.prepare("SELECT json('synthetic-late-fence-failure')"),
          ...statements.slice(at),
        ]);
      }
      return batch(statements);
    };
    await expectCode(
      f.service.withdraw(f.principal, f.mutation()),
      "UNAVAILABLE",
    );
    assert.deepEqual(await rows(f), before);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_lifecycle").first())
        .n,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_lifecycle_operations",
        ).first()
      ).n,
      0,
    );
    let revoked = false;
    f.DB.batch = async (statements) => {
      if (!revoked) {
        revoked = true;
        await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
      }
      return batch(statements);
    };
    await assert.rejects(f.service.withdraw(f.principal, f.mutation()), (e) =>
      ["AUTH_REQUIRED", "FORBIDDEN"].includes(e.code),
    );
    assert.deepEqual(await rows(f), before);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_lifecycle_operations",
        ).first()
      ).n,
      0,
    );
  });
}

test("independent revoked receipts are not captured/restored; missing/tampered original and changed version deny restoration", async (t) => {
  const f = await fixture(t, "SQLite", { other: false, ownCount: 3 });
  const independent = f.receipts[2];
  const independentAt = new Date(Date.now() - 1000).toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE receipt_id=?",
    independentAt,
    independentAt,
    independent.receiptId,
  );
  const withdrawn = await f.service.withdraw(f.principal, f.mutation());
  assert.equal(withdrawn.material.receiptIds.length, 2);
  const initialHash = (
    await f.DB.prepare(
      "SELECT server_hash FROM material_versions WHERE version_id=?",
    )
      .bind(f.materialVersionId)
      .first()
  ).server_hash;
  await f.run(
    "UPDATE material_versions SET server_hash=?,payload=json_set(payload,'$.version.serverSha256',?) WHERE version_id=?",
    "e".repeat(64),
    "e".repeat(64),
    f.materialVersionId,
  );
  await expectCode(
    f.service.restore(f.principal, f.mutation(withdrawn.material.revision)),
    "REVISION_CONFLICT",
  );
  await f.run(
    "UPDATE material_versions SET server_hash=?,payload=json_set(payload,'$.version.serverSha256',?) WHERE version_id=?",
    initialHash,
    initialHash,
    f.materialVersionId,
  );
  const savedOriginal = f.objects.get(
    f.originalRefs.get(f.receipts[0].originalId),
  );
  f.objects.delete(f.originalRefs.get(f.receipts[0].originalId));
  await expectCode(
    f.service.restore(f.principal, f.mutation(withdrawn.material.revision)),
    "RECLAIMED",
  );
  f.objects.set(
    f.originalRefs.get(f.receipts[0].originalId),
    new Uint8Array(savedOriginal.length),
  );
  await expectCode(
    f.service.restore(f.principal, f.mutation(withdrawn.material.revision)),
    "RECLAIMED",
  );
  f.objects.set(f.originalRefs.get(f.receipts[0].originalId), savedOriginal);
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE receipt_id=?",
    independentAt,
    independentAt,
    f.receipts[1].receiptId,
  );
  await expectCode(
    f.service.restore(f.principal, f.mutation(withdrawn.material.revision)),
    "REVISION_CONFLICT",
  );
  const correctAt = withdrawn.material.withdrawnAt;
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE receipt_id=?",
    correctAt,
    correctAt,
    f.receipts[1].receiptId,
  );
  await f.service.restore(f.principal, f.mutation(withdrawn.material.revision));
  const stillRevoked = await f.DB.prepare(
    "SELECT revoked_at FROM material_upload_receipts WHERE receipt_id=?",
  )
    .bind(independent.receiptId)
    .first();
  assert.equal(stillRevoked.revoked_at, independentAt);
});

test("thirty-day exclusive deadline and delayed storage check deny restore; expiry preserves all objects", async (t) => {
  const f = await fixture(t, "SQLite", { other: false });
  const start = Date.now() - 29 * 86400000;
  f.clock(start);
  const withdrawn = await f.service.withdraw(f.principal, f.mutation());
  const deadline = Date.parse(withdrawn.material.retentionUntil);
  assert.equal(
    deadline - Date.parse(withdrawn.material.withdrawnAt),
    30 * 86400000,
  );
  f.clock(deadline);
  assert.equal((await f.service.listTrash(f.principal))[0].canRestore, false);
  await expectCode(
    f.service.restore(f.principal, f.mutation(withdrawn.material.revision)),
    "RECLAIMED",
  );
  f.clock(deadline - 1);
  const get = f.storage.get.bind(f.storage);
  f.storage.get = async (key) => {
    const bytes = await get(key);
    f.clock(deadline);
    return bytes;
  };
  await expectCode(
    f.service.restore(f.principal, f.mutation(withdrawn.material.revision)),
    "RECLAIMED",
  );
  assert.equal(f.objects.size, 3);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_lifecycle_operations",
      ).first()
    ).n,
    1,
  );
});

test("database deadline fence rejects an expired tombstone even when an injected application clock claims it is restorable", async (t) => {
  const f = await fixture(t, "SQLite", { other: false });
  const start = Date.now() - 31 * 86400000;
  f.clock(start);
  const withdrawn = await f.service.withdraw(f.principal, f.mutation());
  f.clock(start + 29 * 86400000);
  assert.equal(
    (await f.service.read(f.principal, f.materialVersionId)).canRestore,
    true,
  );
  await expectCode(
    f.service.restore(f.principal, f.mutation(withdrawn.material.revision)),
    "RECLAIMED",
  );
  assert.equal(
    (await rows(f)).filter((r) => r.owner_id === ALICE && r.revoked_at !== null)
      .length,
    2,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_lifecycle_operations",
      ).first()
    ).n,
    1,
  );
});

test("personal lifecycle ignores another owner's qualification and concurrent receipt changes", async (t) => {
  const f = await fixture(t);
  const other = f.receipts.find((r) => r.accountId === BOB);
  await f.run(
    "UPDATE material_originals SET payload=json_set(payload,'$.original.serverSha256',?) WHERE original_id=?",
    "f".repeat(64),
    other.originalId,
  );
  const batch = f.DB.batch.bind(f.DB);
  let changed = false;
  f.DB.batch = async (statements) => {
    if (!changed) {
      changed = true;
      await f.run(
        "UPDATE material_upload_receipts SET payload=json_set(payload,'$.verifiedAt',?) WHERE receipt_id=?",
        new Date().toISOString(),
        other.receiptId,
      );
    }
    return batch(statements);
  };
  const withdrawn = await f.service.withdraw(f.principal, f.mutation());
  assert.equal(changed, true);
  assert.equal((await internalLifecycle(f)).sharedMaterial, "retain");
  assert.equal((await internalLifecycle(f)).otherActiveReferences, 0);
  const beforeRestore = (await rows(f)).filter((row) => row.owner_id === BOB);
  const restored = await f.service.restore(
    f.principal,
    f.mutation(withdrawn.material.revision),
  );
  assert.equal(restored.material.state, "active");
  assert.deepEqual(
    (await rows(f)).filter((row) => row.owner_id === BOB),
    beforeRestore,
  );
});

test("personal lifecycle remains available without a retired clean manifest", async (t) => {
  const f = await fixture(t, "SQLite", { other: false });
  await f.run(
    "UPDATE material_versions SET payload=json_set(payload,'$.manifest',NULL) WHERE version_id=?",
    f.materialVersionId,
  );
  assert.equal(
    (await f.service.read(f.principal, f.materialVersionId)).state,
    "active",
  );
  const withdrawn = await f.service.withdraw(f.principal, f.mutation());
  const restored = await f.service.restore(
    f.principal,
    f.mutation(withdrawn.material.revision),
  );
  assert.equal(restored.material.state, "active");
});

test("immutable historical reference metadata still decodes and replays without rewriting evidence", async (t) => {
  const f = await fixture(t, "SQLite", { other: false });
  const input = f.mutation();
  const saved = await f.service.withdraw(f.principal, input);
  const record = await internalLifecycle(f);
  for (const [sharedMaterial, otherActiveReferences] of [
    ["trash_restore_only", 0],
    ["retain", 1],
    ["retain", null],
  ]) {
    const evidence = JSON.stringify({
      ...record,
      sharedMaterial,
      otherActiveReferences,
    });
    const receipt = JSON.stringify({
      ...saved,
      material: { ...saved.material, sharedMaterial, otherActiveReferences },
    });
    await f.run(
      "UPDATE material_lifecycle SET payload=? WHERE owner_id=? AND version_id=?",
      evidence,
      ALICE,
      f.materialVersionId,
    );
    await f.run(
      "UPDATE material_lifecycle_operations SET receipt=?,evidence=? WHERE owner_id=? AND operation_id=?",
      receipt,
      evidence,
      ALICE,
      input.operationId,
    );
    assert.deepEqual(await f.service.withdraw(f.principal, input), saved);
    assert.deepEqual(
      {
        ...(await f.DB.prepare(
          "SELECT receipt,evidence FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
        )
          .bind(ALICE, input.operationId)
          .first()),
      },
      { receipt, evidence },
    );
  }
});

test("forged principal, foreign tombstone and unexpected client identity/time fields deny without changes", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.service.withdraw({ ...f.principal }, f.mutation()),
    (e) => e.code === "FORBIDDEN",
  );
  const saved = await f.service.withdraw(f.principal, f.mutation());
  await expectCode(
    f.service.restore(f.bob, f.mutation(saved.material.revision)),
    "REVISION_CONFLICT",
  );
  await expectCode(
    f.service.withdraw(f.principal, {
      ...f.mutation(saved.material.revision),
      ownerId: BOB,
    }),
    "INVALID_INPUT",
  );
  await expectCode(
    f.service.restore(f.principal, {
      ...f.mutation(saved.material.revision),
      now: new Date().toISOString(),
    }),
    "INVALID_INPUT",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_lifecycle_operations",
      ).first()
    ).n,
    1,
  );
});

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: stage5 lifecycle hardening bounds fast app time and rolls back ignored operation before same-ID retry`, async (t) => {
    const f = await fixture(t, runtime, { other: false });
    const originalRows = await rows(f);
    const databaseTime = async () => {
      const clock = await f.DB.prepare(
        "SELECT CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER) AS nowMs",
      ).first();
      assert.equal(Number.isSafeInteger(clock.nowMs), true);
      return clock.nowMs;
    };
    const beforeDatabaseTime = await databaseTime();
    f.clock(beforeDatabaseTime + 30 * 86400000);
    const withdrawInput = f.mutation();
    await f.run(
      "CREATE TRIGGER stage5_ignore_material_operation BEFORE INSERT ON material_lifecycle_operations BEGIN SELECT RAISE(IGNORE); END",
    );
    await expectCode(
      f.service.withdraw(f.principal, withdrawInput),
      "UNAVAILABLE",
    );
    assert.deepEqual(await rows(f), originalRows);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_lifecycle").first())
        .n,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_lifecycle_operations",
        ).first()
      ).n,
      0,
    );
    await f.run("DROP TRIGGER stage5_ignore_material_operation");
    const withdrawn = await f.service.withdraw(f.principal, withdrawInput);
    const afterDatabaseTime = await databaseTime();
    assert.equal(withdrawn.operationId, withdrawInput.operationId);
    assert.equal(
      withdrawn.requestHash,
      await f.materialLifecycleRequestHash(ALICE, "withdraw", withdrawInput),
    );
    const withdrawnAt = Date.parse(withdrawn.material.withdrawnAt);
    const retentionUntil = Date.parse(withdrawn.material.retentionUntil);
    assert.ok(withdrawnAt >= beforeDatabaseTime);
    assert.ok(withdrawnAt <= afterDatabaseTime);
    assert.equal(retentionUntil - withdrawnAt, 30 * 86400000);
    assert.ok(retentionUntil <= afterDatabaseTime + 30 * 86400000);

    // Resume the normal application clock; no simulated 31-day wait or
    // provider/database clock override is used to claim restoration success.
    f.clock(await databaseTime());
    assert.equal(
      (await f.service.read(f.principal, f.materialVersionId)).canRestore,
      true,
    );
    const restoreInput = f.mutation(withdrawn.material.revision);
    const beforeReceipts = await rows(f);
    const beforeLifecycle = await f.DB.prepare(
      "SELECT * FROM material_lifecycle WHERE owner_id=? AND version_id=?",
    )
      .bind(ALICE, f.materialVersionId)
      .first();
    const beforeOperations = (
      await f.DB.prepare(
        "SELECT * FROM material_lifecycle_operations ORDER BY owner_id,operation_id",
      ).all()
    ).results;
    await f.run(
      "CREATE TRIGGER stage5_ignore_material_operation BEFORE INSERT ON material_lifecycle_operations BEGIN SELECT RAISE(IGNORE); END",
    );
    await expectCode(
      f.service.restore(f.principal, restoreInput),
      "UNAVAILABLE",
    );
    assert.deepEqual(await rows(f), beforeReceipts);
    assert.deepEqual(
      await f.DB.prepare(
        "SELECT * FROM material_lifecycle WHERE owner_id=? AND version_id=?",
      )
        .bind(ALICE, f.materialVersionId)
        .first(),
      beforeLifecycle,
    );
    assert.deepEqual(
      (
        await f.DB.prepare(
          "SELECT * FROM material_lifecycle_operations ORDER BY owner_id,operation_id",
        ).all()
      ).results,
      beforeOperations,
    );
    assert.equal(
      await f.DB.prepare(
        "SELECT operation_id FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
      )
        .bind(ALICE, restoreInput.operationId)
        .first(),
      null,
    );

    await f.run("DROP TRIGGER stage5_ignore_material_operation");
    const restored = await f.service.restore(f.principal, restoreInput);
    assert.equal(restored.material.state, "active");
    assert.equal(restored.operationId, restoreInput.operationId);
    assert.equal(
      restored.requestHash,
      await f.materialLifecycleRequestHash(ALICE, "restore", restoreInput),
    );
    assert.deepEqual(await rows(f), originalRows);
    assert.deepEqual(
      await f.service.restore(f.principal, restoreInput),
      restored,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_lifecycle_operations",
        ).first()
      ).n,
      2,
    );
    assert.equal(f.objects.size, 3);
  });
}

test("lifecycle read does not wait on hanging initialQuestions fallback", async (t) => {
  const f = await fixture(t, "SQLite");
  let started = false;
  const service = new f.MaterialLifecycleService({
    db: f.DB,
    identity: f.instance.access.identity,
    storage: f.storage,
    now: () => new Date(),
    initialQuestions: async () => {
      started = true;
      await new Promise(() => {});
    },
  });
  const view = await Promise.race([
    service.read(f.principal, f.materialVersionId),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("lifecycle read hung")), 1000),
    ),
  ]);
  assert.equal(view.state, "active");
  assert.equal(view.affectedQuestionCount, null);
  assert.equal(started, false);
});
