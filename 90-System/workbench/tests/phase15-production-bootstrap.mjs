// Actual isolated D1/R2 and synthetic HTTP/account-settlement responses only.
// These functional tests do not replace any production review or permission audit.
import test from "node:test";
import assert from "node:assert/strict";
import {
  bootstrapFixture,
  EMPTY_BUDGET_POOL,
  ALICE,
  BOB,
} from "./phase15-production-bootstrap-helper.mjs";
import {
  COURSE_ID,
  textPdf,
  SOURCE,
  syntheticProvider,
} from "./fixtures/stage2-dataset.mjs";

test("bootstrap rejects absent review, wrong source/version and wrong private bucket before any secret access", async (t) => {
  const f = await bootstrapFixture(t);
  const invalid = [
    [f.freshEnv(), ""],
    [f.freshEnv(), "f".repeat(40)],
    [f.freshEnv({ MATERIAL_ORIGINALS: f.clean }), f.sourceRevision],
    [f.freshEnv({ MATERIAL_CLEAN: f.trackedOriginals }), f.sourceRevision],
    [f.freshEnv({ ACCOUNTS_ENABLED: "false" }), f.sourceRevision],
  ];
  for (const [env, source] of invalid) {
    await assert.rejects(
      f.api.registerProductionResourceBootstrap(env, source),
    );
    assert.equal(f.api.stage2Runtime(env), undefined);
  }
  f.deployment.sourceRevision = "e".repeat(40);
  await f.save();
  await assert.rejects(
    f.api.registerProductionResourceBootstrap(f.freshEnv(), f.sourceRevision),
  );
  f.deployment.sourceRevision = f.sourceRevision;
  f.deployment.assemblyApprovalId = "absent-synthetic-assembly";
  await f.save();
  const absent = f.freshEnv();
  await assert.rejects(
    f.api.registerProductionResourceBootstrap(absent, f.sourceRevision),
    /admission closed/,
  );
  assert.equal(f.api.stage2Runtime(absent), undefined);
  assert.equal(f.secretReads(), 0);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_model_calls").first())
      .n,
    0,
  );
});

test("private R2 review reader rejects Unicode paths, altered digest, oversized and malformed UTF-8 records", async (t) => {
  const f = await bootstrapFixture(t);
  const reader = f.api.createProductionReviewReaders(f.trackedOriginals);
  const before = f.keysRead.length;
  for (const id of [
    "../escape",
    "approval\uFF0Fescape",
    "approval\u202E",
    "approval/escape",
  ])
    assert.throws(() => reader.assembly.read(id), /admission closed/);
  await assert.rejects(
    reader.assembly.readEvidence("schema/escape", "a".repeat(64)),
    /admission closed/,
  );
  assert.throws(
    () => reader.deployment("b".repeat(40) + "\u200B"),
    /admission closed/,
  );
  assert.equal(f.keysRead.length, before);
  const hash = f.review.evidence.schema;
  const key = `release-reviews/evidence/schema/${hash}.json`;
  const old = JSON.parse(await (await f.originals.get(key)).text());
  await f.originals.put(
    key,
    JSON.stringify({ ...old, evidence: { ...old.evidence, synthetic: false } }),
  );
  assert.equal(await reader.assembly.readEvidence("schema", hash), null);
  await f.originals.put(
    "release-reviews/assembly/oversized.json",
    " ".repeat(256001),
  );
  await assert.rejects(reader.assembly.read("oversized"), /admission closed/);
  await f.originals.put(
    "release-reviews/assembly/invalid-utf8.json",
    Uint8Array.from([0xc3, 0x28]),
  );
  await assert.rejects(
    reader.assembly.read("invalid-utf8"),
    /admission closed/,
  );
  assert.equal(f.secretReads(), 0);
});

test("actual R2 bootstrap preserves the required permissionAudit gate before production runtime/model registration", async (t) => {
  const f = await bootstrapFixture(t, { model: true });
  await f.originals.delete(
    `release-reviews/evidence/permissionAudit/${f.review.evidence.permissionAudit}.json`,
  );
  await assert.rejects(
    f.api.registerProductionResourceBootstrap(f.env, f.sourceRevision),
    /admission closed/,
  );
  assert.equal(f.api.stage2Runtime(f.env), undefined);
  assert.equal(f.secretReads(), 0);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
    0,
  );
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
});

test("R2 methods and summaries are digest-bound; wrong methods and missing summaries close assembly", async (t) => {
  const f = await bootstrapFixture(t);
  const readers = f.api.createProductionReviewReaders(f.trackedOriginals);
  const kind = "permissionAudit";
  const originalDigest = f.review.evidence[kind];
  const original = JSON.parse(
    await (
      await f.originals.get(
        `release-reviews/evidence/${kind}/${originalDigest}.json`,
      )
    ).text(),
  );
  const valid = await readers.assembly.readEvidence(kind, originalDigest);
  assert.equal(valid.method, "review");
  assert.match(valid.summary, /SYNTHETIC_ONLY/);
  for (const patch of [
    { method: "verified" },
    { method: undefined },
    { summary: " " },
  ]) {
    const payload = { ...original.evidence, ...patch };
    const digest = await f.api.releaseDigest(
      f.api.releaseCanonicalJson(payload),
    );
    await f.put(`evidence/${kind}/${digest}.json`, {
      ...original,
      evidence: payload,
    });
    f.review.evidence[kind] = digest;
    await f.save();
    const env = f.freshEnv();
    await assert.rejects(
      f.api.registerProductionResourceBootstrap(env, f.sourceRevision),
      /admission closed/,
    );
    assert.equal(f.api.stage2Runtime(env), undefined);
  }
  // Unhashed binding metadata cannot override the digest-bound report method.
  await f.put(`evidence/${kind}/${originalDigest}.json`, {
    ...original,
    binding: { ...original.binding, method: "waiver" },
  });
  assert.equal(await readers.assembly.readEvidence(kind, originalDigest), null);
  assert.equal(f.secretReads(), 0);
});

function maintenanceDescriptors(db) {
  return Object.fromEntries(
    ["prepare", "batch", "exec", "withSession"].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(db, key),
    ]),
  );
}

async function removeLateApproval(f, kind) {
  if (kind === "owner") {
    const key = `release-reviews/owner/${f.deployment.owner.approvalId}.json`;
    await f.originals.delete(key);
    return key;
  }
  f.deployment.bootstrap = {
    approvalId: "missing-synthetic-admission",
    input: {
      operationId: crypto.randomUUID(),
      revision: f.review.initialClosedRevision,
      state: "closed",
      manifestHash: f.review.manifestHash,
    },
  };
  await f.save();
  return "release-reviews/admission/missing-synthetic-admission.json";
}

async function databaseState(api, db) {
  const names = await db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
    .all();
  assert.equal(names.success, true);
  const tables = {};
  for (const { name } of names.results) {
    if (name.startsWith("sqlite_") || name.startsWith("_cf_")) continue;
    const rows = await db
      .prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`)
      .all();
    assert.equal(rows.success, true);
    tables[name] = rows.results.map(api.releaseCanonicalJson).sort();
  }
  return api.requestHash(tables);
}

function reviewedAssemblyAuthority(f, db) {
  return f.api.loadProductionAssemblyAuthority({
    database: db,
    approvalId: f.review.approvalId,
    sourceRevision: f.sourceRevision,
    resourceIds: f.review.resourceIds,
    root: f.api.createProductionReviewReaders(f.trackedOriginals).assembly,
  });
}

for (const runtime of ["SQLite", "D1"]) {
  for (const kind of ["owner", "admission"]) {
    test(`${runtime}: late missing ${kind} approval restores the unbound DB and preserves real legacy routes`, async (t) => {
      const f = await bootstrapFixture(t, { owner: true, runtime });
      const db = { ...f.native };
      const env = f.freshEnv({ DB: db });
      const descriptors = maintenanceDescriptors(db);
      const missingKey = await removeLateApproval(f, kind);
      const legacy = async () =>
        f.api.cloudRequest(await f.request(ALICE, "/api/local/data"), env);
      assert.equal(f.api.hasReleaseMaintenance(db), false);
      assert.equal((await legacy()).status, 200);
      await f.api.registerProductionResourceBootstrap(env, f.sourceRevision);
      for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(
          f.api.ensureReviewedProductionRuntime(env, f.sourceRevision),
        );
        assert.ok(f.keysRead.includes(missingKey));
        assert.equal((await legacy()).status, 200);
        assert.equal(f.api.hasReleaseMaintenance(db), false);
        assert.deepEqual(maintenanceDescriptors(db), descriptors);
        assert.equal(f.api.stage2Runtime(env), undefined);
        const identity = await f.api.cloudRequest(
          await f.request(ALICE, "/me"),
          env,
        );
        assert.equal(identity.status, 200);
        assert.equal((await identity.json()).accountId, ALICE);
        assert.equal(
          (
            await f.api.cloudRequest(
              await f.request(ALICE, "/learning/history"),
              env,
            )
          ).status,
          503,
        );
      }
      assert.equal(f.secretReads(), 0);
    });
  }

  test(`${runtime}: late owner rejection preserves the existing maintenance fence and offline authority identity`, async (t) => {
    const f = await bootstrapFixture(t, { owner: true, runtime });
    const descriptors = maintenanceDescriptors(f.DB);
    const before = await f.api.maintenanceSnapshot(f.DB);
    const missingKey = await removeLateApproval(f, "owner");
    f.api.assertReleaseOfflineAuthority(f.DB, f.offlineAuthority);
    await f.api.registerProductionResourceBootstrap(f.env, f.sourceRevision);
    await assert.rejects(
      f.api.ensureReviewedProductionRuntime(f.env, f.sourceRevision),
    );
    assert.ok(f.keysRead.includes(missingKey));
    assert.equal(f.api.hasReleaseMaintenance(f.DB), true);
    assert.doesNotThrow(() =>
      f.api.assertReleaseOfflineAuthority(f.DB, f.offlineAuthority),
    );
    assert.deepEqual(maintenanceDescriptors(f.DB), descriptors);
    assert.deepEqual(await f.api.maintenanceSnapshot(f.DB), before);
    assert.equal(f.api.stage2Runtime(f.env), undefined);
    assert.equal(
      (
        await f.api.cloudRequest(
          await f.request(ALICE, "/api/local/data"),
          f.env,
        )
      ).status,
      503,
    );
    assert.equal(f.secretReads(), 0);
  });

  test(`${runtime}: successful closed assembly keeps its runtime and fence and rejects a real legacy session write without DB changes`, async (t) => {
    const f = await bootstrapFixture(t, { runtime });
    await f.api.registerProductionResourceBootstrap(f.env, f.sourceRevision);
    const installed = await f.api.ensureReviewedProductionRuntime(
      f.env,
      f.sourceRevision,
    );
    assert.ok(installed);
    assert.equal(f.api.stage2Runtime(f.env), installed);
    assert.equal(f.api.hasReleaseMaintenance(f.DB), true);
    assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
    // This compatibility assembly uses the real legacy release fence. It has
    // no newer site toggle; the missing row means the site flag defaults open.
    assert.equal(f.api.hasSiteMaintenance(f.DB), false);
    assert.equal(
      await f.DB.prepare(
        "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
      ).first(),
      null,
    );
    assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, false);
    await assert.rejects(
      f.api.assertMaintenanceOpen(f.DB),
      (error) =>
        error instanceof f.api.ReleaseMaintenanceError &&
        error.code === "MAINTENANCE_CLOSED",
    );
    console.log(
      JSON.stringify({
        runtime,
        legacyFence: "closed",
        siteFlag: false,
        siteRowPresent: false,
        errorClass: "ReleaseMaintenanceError",
        errorCode: "MAINTENANCE_CLOSED",
      }),
    );
    const before = await databaseState(f.api, f.DB);
    // This is the existing cloud_sessions write route in cloud/handler.ts.
    const response = await f.api.cloudRequest(
      await f.request(ALICE, "/api/local/sessions", {
        method: "POST",
        input: {
          id: crypto.randomUUID(),
          requestId: crypto.randomUUID(),
          finish: false,
          answers: {},
        },
      }),
      f.env,
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("X-Workbench-Maintenance"), "1");
    assert.equal(response.headers.get("Retry-After"), "60");
    assert.match((await response.json()).error, /维护/);
    assert.equal(await databaseState(f.api, f.DB), before);
    assert.equal(f.api.stage2Runtime(f.env), installed);
    assert.equal(f.api.hasReleaseMaintenance(f.DB), true);
    assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
    assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, false);
    assert.equal(f.secretReads(), 0);
  });

  test(`${runtime}: repairing the actual synthetic R2 owner approval permits the same env to retry successfully after late failure`, async (t) => {
    const f = await bootstrapFixture(t, { owner: true, runtime });
    const db = { ...f.native };
    const env = f.freshEnv({ DB: db });
    const key = `release-reviews/owner/${f.deployment.owner.approvalId}.json`;
    const record = JSON.parse(await (await f.originals.get(key)).text());
    const before = await f.api.requestHash(
      (
        await db
          .prepare(
            "SELECT user_id,payload FROM user_workbench_snapshots ORDER BY user_id",
          )
          .all()
      ).results,
    );
    await f.originals.delete(key);
    await f.api.registerProductionResourceBootstrap(env, f.sourceRevision);
    await assert.rejects(
      f.api.ensureReviewedProductionRuntime(env, f.sourceRevision),
    );
    assert.ok(f.keysRead.includes(key));
    assert.equal(f.api.hasReleaseMaintenance(db), false);
    assert.equal(f.api.stage2Runtime(env), undefined);
    // Avoid legacy authentication before activation: it can create a profile,
    // which would change this record's explicit expected-null display facts.
    await f.put(`owner/${record.approvalId}.json`, record);
    const installed = await f.api.ensureReviewedProductionRuntime(
      env,
      f.sourceRevision,
    );
    assert.ok(installed);
    assert.equal(f.api.stage2Runtime(env), installed);
    assert.equal(f.api.hasReleaseMaintenance(db), true);
    assert.deepEqual(await f.api.readLegacyOwnerBinding(db), f.ownerBinding);
    assert.equal((await f.api.maintenanceSnapshot(db)).state, "closed");
    assert.equal(
      await f.api.ensureReviewedProductionRuntime(env, f.sourceRevision),
      installed,
    );
    assert.equal(
      await f.api.requestHash(
        (
          await db
            .prepare(
              "SELECT user_id,payload FROM user_workbench_snapshots ORDER BY user_id",
            )
            .all()
        ).results,
      ),
      before,
    );
    assert.equal(f.secretReads(), 0);
  });

  test(`${runtime}: a concurrent failed scope cannot remove a later successful production binding`, async (t) => {
    const f = await bootstrapFixture(t, { runtime });
    const db = { ...f.native };
    const firstAuthority = await reviewedAssemblyAuthority(f, db);
    const secondAuthority = await reviewedAssemblyAuthority(f, db);
    assert.notEqual(firstAuthority, secondAuthority);
    const firstEntered = Promise.withResolvers();
    const secondEntered = Promise.withResolvers();
    const finishFirst = Promise.withResolvers();
    const finishSecond = Promise.withResolvers();
    t.after(() => {
      finishFirst.resolve();
      finishSecond.resolve();
    });
    const first = f.api.withProductionReleaseMaintenance(
      db,
      firstAuthority,
      async () => {
        firstEntered.resolve();
        await finishFirst.promise;
        throw Error("SYNTHETIC_LATE_CONCURRENT_FAILURE");
      },
    );
    const rejected = assert.rejects(first, /SYNTHETIC_LATE_CONCURRENT_FAILURE/);
    await firstEntered.promise;
    assert.equal(
      f.api.hasProductionReleaseMaintenance(db, firstAuthority),
      true,
    );
    const second = f.api.withProductionReleaseMaintenance(
      db,
      secondAuthority,
      async () => {
        secondEntered.resolve();
        await finishSecond.promise;
        return "SYNTHETIC_SUCCESSFUL_BINDING";
      },
    );
    await secondEntered.promise;
    finishSecond.resolve();
    assert.equal(await second, "SYNTHETIC_SUCCESSFUL_BINDING");
    const installedDescriptors = maintenanceDescriptors(db);
    assert.equal(
      f.api.hasProductionReleaseMaintenance(db, secondAuthority),
      true,
    );
    finishFirst.resolve();
    await rejected;
    assert.equal(f.api.hasReleaseMaintenance(db), true);
    assert.equal(
      f.api.hasProductionReleaseMaintenance(db, secondAuthority),
      true,
    );
    assert.equal(
      f.api.hasProductionReleaseMaintenance(db, firstAuthority),
      false,
    );
    assert.deepEqual(maintenanceDescriptors(db), installedDescriptors);
    assert.equal((await f.api.maintenanceSnapshot(db)).state, "closed");
    assert.equal(f.secretReads(), 0);
  });

  for (const existingFence of [false, true]) {
    for (const firstFailure of ["first", "second"]) {
      test(`${runtime}: both concurrent scopes fail ${firstFailure}-installed first and restore ${existingFence ? "the existing fence identity" : "native DB and real legacy routes"}`, async (t) => {
        const f = await bootstrapFixture(t, { owner: true, runtime });
        const db = existingFence ? f.DB : { ...f.native };
        const env = existingFence ? f.env : f.freshEnv({ DB: db });
        const descriptors = maintenanceDescriptors(db);
        const before = existingFence
          ? await f.api.maintenanceSnapshot(db)
          : null;
        const legacy = async () =>
          f.api.cloudRequest(await f.request(ALICE, "/api/local/data"), env);
        assert.equal((await legacy()).status, existingFence ? 503 : 200);
        const firstAuthority = await reviewedAssemblyAuthority(f, db);
        const secondAuthority = await reviewedAssemblyAuthority(f, db);
        assert.notEqual(firstAuthority, secondAuthority);
        const firstEntered = Promise.withResolvers();
        const secondEntered = Promise.withResolvers();
        const finishFirst = Promise.withResolvers();
        const finishSecond = Promise.withResolvers();
        t.after(() => {
          finishFirst.resolve();
          finishSecond.resolve();
        });
        const first = f.api.withProductionReleaseMaintenance(
          db,
          firstAuthority,
          async () => {
            firstEntered.resolve();
            await finishFirst.promise;
            throw Error("SYNTHETIC_FIRST_SCOPE_FAILURE");
          },
        );
        const rejectedFirst = assert.rejects(
          first,
          /SYNTHETIC_FIRST_SCOPE_FAILURE/,
        );
        await firstEntered.promise;
        const second = f.api.withProductionReleaseMaintenance(
          db,
          secondAuthority,
          async () => {
            secondEntered.resolve();
            await finishSecond.promise;
            throw Error("SYNTHETIC_SECOND_SCOPE_FAILURE");
          },
        );
        const rejectedSecond = assert.rejects(
          second,
          /SYNTHETIC_SECOND_SCOPE_FAILURE/,
        );
        await secondEntered.promise;
        assert.equal(
          f.api.hasProductionReleaseMaintenance(db, secondAuthority),
          true,
        );
        if (firstFailure === "first") {
          finishFirst.resolve();
          await rejectedFirst;
          assert.equal(
            f.api.hasProductionReleaseMaintenance(db, secondAuthority),
            true,
          );
          finishSecond.resolve();
          await rejectedSecond;
        } else {
          finishSecond.resolve();
          await rejectedSecond;
          assert.equal(
            f.api.hasProductionReleaseMaintenance(db, firstAuthority),
            true,
          );
          finishFirst.resolve();
          await rejectedFirst;
        }
        assert.equal(f.api.hasReleaseMaintenance(db), existingFence);
        if (existingFence) {
          assert.doesNotThrow(() =>
            f.api.assertReleaseOfflineAuthority(db, f.offlineAuthority),
          );
          assert.deepEqual(await f.api.maintenanceSnapshot(db), before);
        }
        assert.deepEqual(maintenanceDescriptors(db), descriptors);
        assert.equal((await legacy()).status, existingFence ? 503 : 200);
        assert.equal(f.api.stage2Runtime(env), undefined);
        assert.equal(f.secretReads(), 0);
      });
    }
  }
}

test("isolated complete bootstrap settles response usage through the HTTP port to edited confirmation; every unsanitized page stays blocked", async (t) => {
  const f = await bootstrapFixture(t, {
    model: true,
    owner: true,
    budgetPool: true,
  });
  const privateBefore = await f.api.requestHash(
    (
      await f.DB.prepare(
        "SELECT user_id,payload FROM user_workbench_snapshots ORDER BY user_id",
      ).all()
    ).results,
  );
  let sends = 0;
  const globalFetch = globalThis.fetch;
  let stubFailure;
  const syntheticSend = async (url, options) => {
    sends++;
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.equal(options.method, "POST");
    assert.ok(options.signal instanceof AbortSignal);
    const body = JSON.parse(options.body);
    assert.equal(body.model, "deepseek-flash");
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.equal(Object.hasOwn(body, "reasoning_effort"), false);
    const domain = JSON.parse(JSON.parse(body.messages[1].content).source);
    assert.equal(domain.extractedPages[0].text, SOURCE);
    const draft = await syntheticProvider.classify(domain);
    const usage = {
      provider: "deepseek",
      model: "deepseek-flash",
      promptTokens: 100,
      completionTokens: 64,
      totalTokens: 164,
      cacheHitTokens: 0,
      cacheMissTokens: 100,
      reasoningTokens: 0,
    };
    const envelope = {
      model: "deepseek-flash",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: JSON.stringify(draft) },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 64,
        total_tokens: 164,
        prompt_cache_hit_tokens: 0,
        prompt_cache_miss_tokens: 100,
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    };
    const raw = JSON.stringify(envelope);
    const rows = (
      await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id LIKE 'stage2-budget:execution.%'",
      ).all()
    ).results;
    assert.equal(rows.length, 1);
    const execution = JSON.parse(rows[0].payload);
    assert.equal(execution.state, "dispatch_intent");
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_model_calls WHERE state='pending'",
        ).first()
      ).n,
      1,
    );
    // A conflicting account receipt must not replace response-usage pricing.
    await f.put(`settlements/${execution.requestHash}.json`, {
      schemaVersion: "unnc-production-model-settlement-v1",
      source: "account_settlement",
      requestHash: execution.requestHash,
      captureHash: await f.api.bytesHash(new TextEncoder().encode(raw)),
      providerRequestId: "synthetic-request-only",
      usage,
      currency: "CNY",
      chargedCostMicros: 25_000,
      settlementRef: "synthetic-account-receipt-only",
    });
    return new Response(raw, {
      headers: {
        "Content-Type": "application/json",
        "x-request-id": "synthetic-request-only",
      },
    });
  };
  const syntheticFetch = async (...args) => {
    try {
      return await syntheticSend(...args);
    } catch (error) {
      stubFailure = error;
      throw error;
    }
  };
  // Transport captures this explicit synthetic function at construction. Restore
  // the process global immediately, before business requests or assertions run.
  try {
    globalThis.fetch = syntheticFetch;
    await f.api.registerProductionResourceBootstrap(f.env, f.sourceRevision);
    await f.api.ensureReviewedProductionRuntime(f.env, f.sourceRevision);
  } finally {
    globalThis.fetch = globalFetch;
  }
  assert.equal(sends, 0);
  assert.equal(f.secretReads(), 0);
  const runtime = f.api.stage2Runtime(f.env);
  assert.ok(runtime);
  assert.deepEqual(await f.api.readLegacyOwnerBinding(f.DB), f.ownerBinding);
  const renamed = await f.DB.prepare(
    "SELECT username FROM auth_users WHERE id=?",
  )
    .bind(ALICE)
    .first();
  assert.equal(renamed.username, "provestx");
  const destiny = await f.DB.prepare(
    "SELECT count(*) n FROM account_profiles WHERE user_id=?",
  )
    .bind(BOB)
    .first();
  assert.equal(destiny.n, 0);
  assert.equal(
    await f.api.requestHash(
      (
        await f.DB.prepare(
          "SELECT user_id,payload FROM user_workbench_snapshots ORDER BY user_id",
        ).all()
      ).results,
    ),
    privateBefore,
  );
  await f.open();
  const destinyIdentity = await f.api
    .productionModelDomainServices(f.env)
    .identity.resolve(await f.request(BOB, "/me"));
  assert.equal(destinyIdentity.username, "⁺destinyRR₊");
  const call = async (actor, route, options) =>
    f.api.cloudRequest(await f.request(actor, route, options), f.env);
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic-bootstrap-only.pdf");
  form.set("file", new Blob([textPdf()]), "synthetic-bootstrap-only.pdf");
  const upload = await call(ALICE, "/intake/upload", { method: "POST", form });
  assert.equal(upload.status, 200, await upload.clone().text());
  const staged = await upload.json();
  assert.equal(staged.state, "staged");
  await f.api.reconcileScheduledStage2(f.env);
  await f.api.reconcileScheduledStage2(f.env);
  assert.equal(sends, 0, "Background reconciliation must not dispatch AI");
  const parsedResponse = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: staged.intakeId,
      expectedRevision: staged.revision,
    },
  });
  assert.equal(parsedResponse.status, 200, await parsedResponse.clone().text());
  const parsed = await parsedResponse.json();
  assert.equal(parsed.modelJob.state, "queued", JSON.stringify(parsed));
  assert.equal(sends, 0, "Foreground parse must not dispatch the model");
  const modelResponse = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: parsed.modelJob.operationId,
      intakeId: parsed.intakeId,
      expectedRevision: parsed.revision,
    },
  });
  assert.equal(modelResponse.status, 200, await modelResponse.clone().text());
  assert.ifError(stubFailure);
  const status = await (
    await call(ALICE, "/intake/status?intakeId=" + staged.intakeId)
  ).json();
  assert.equal(
    sends,
    1,
    "Exactly one synthetic HTTP request must be dispatched",
  );
  assert.equal(
    f.keysRead.filter((key) => key.startsWith("release-reviews/settlements/"))
      .length,
    0,
    "Response usage must settle without reading the account receipt",
  );
  assert.equal(status.state, "awaiting_confirmation");
  assert.equal(status.modelJob.state, "complete", JSON.stringify(status));
  assert.equal(status.draft.value.classification.courseId, COURSE_ID);
  assert.equal(status.draft.value.tasks.length, 1);
  assert.equal(sends, 1);
  assert.equal(f.secretReads(), 1);
  // Uploads settle only in the single daily ledger; the old pool is untouched.
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
      ).first()
    ).payload,
    EMPTY_BUDGET_POOL,
  );
  const usage = (
    await f.DB.prepare(
      "SELECT purpose,state,charged_cost_micros,budget_binding FROM ai_daily_usage WHERE state!='imported'",
    ).all()
  ).results;
  assert.equal(usage.length, 1);
  assert.equal(usage[0].purpose, "upload");
  assert.equal(usage[0].state, "settled");
  assert.equal(usage[0].charged_cost_micros, 712);
  assert.equal(
    JSON.parse(usage[0].budget_binding).request.intakeId,
    staged.intakeId,
  );
  const callLedger = await f.DB.prepare(
    "SELECT state,payload FROM material_model_calls",
  ).first();
  assert.equal(callLedger.state, "complete");
  const callResult = JSON.parse(callLedger.payload);
  assert.equal(callResult.billing, "reported");
  assert.deepEqual(callResult.usage, {
    provider: "deepseek",
    model: "deepseek-flash",
    promptTokens: 100,
    completionTokens: 64,
    totalTokens: 164,
    cacheHitTokens: 0,
    cacheMissTokens: 100,
    reasoningTokens: 0,
  });
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_task_links").first())
      .n,
    0,
  );
  const input = f.confirmation(status);
  input.tasks[0].title = "User edited synthetic production-port task";
  const confirmed = await call(ALICE, "/intake/confirm", {
    method: "POST",
    input,
  });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const receipt = await confirmed.json();
  assert.equal(receipt.saved, true);
  assert.deepEqual(
    await (
      await call(ALICE, "/intake/confirm", { method: "POST", input })
    ).json(),
    receipt,
  );
  const ownDataResponse = await call(ALICE, "/api/local/data");
  const ownData = await ownDataResponse.json();
  assert.equal(ownDataResponse.status, 200, JSON.stringify(ownData));
  assert.equal(ownData.tasks[0].title, input.tasks[0].title);
  assert.equal(
    (await (await call(BOB, "/api/local/data")).json()).tasks.length,
    0,
  );
  assert.equal(
    (await call(BOB, "/intake/status?intakeId=" + staged.intakeId)).status,
    404,
  );
  const stored = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_versions WHERE version_id=?",
      )
        .bind(receipt.materialVersionId)
        .first()
    ).payload,
  );
  assert.equal(stored.manifest.state, "failed");
  assert.deepEqual(stored.manifest.pages, [
    {
      page: 1,
      state: "blocked",
      cleanRef: null,
      reason: "NO_VERIFIED_CLEAN_SOURCE",
    },
  ]);
  assert.equal(stored.initial, null);
  assert.equal(
    (
      await call(ALICE, "/materials/eligibility", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          materialVersionId: receipt.materialVersionId,
        },
      })
    ).status,
    404,
  );
  const preview = await call(
    ALICE,
    "/materials/preview?materialVersionId=" + receipt.materialVersionId,
  );
  assert.equal(preview.status, 200);
  const descriptor = (await preview.json()).personalOriginal;
  assert.equal(descriptor.materialVersionId, receipt.materialVersionId);
  assert.equal(descriptor.originalId, status.receipt.originalId);
  assert.equal(
    (
      await (
        await call(
          BOB,
          "/materials/preview?materialVersionId=" + receipt.materialVersionId,
        )
      ).json()
    ).personalOriginal,
    null,
  );
  assert.equal(
    (
      await call(
        ALICE,
        `/materials/clean-page?materialVersionId=${receipt.materialVersionId}&page=1`,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await call(
        BOB,
        "/materials/original?originalId=" + status.receipt.originalId,
      )
    ).status,
    404,
  );
  const original = await call(
    ALICE,
    "/materials/original?originalId=" + status.receipt.originalId,
  );
  assert.equal(original.status, 200);
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()), textPdf());
  assert.equal((await f.clean.list()).objects.length, 0);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_contributors").first())
      .n,
    0,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='personal'",
      ).first()
    ).payload,
    '{"marker":"SYNTHETIC_LEGACY_UNCHANGED"}',
  );
  await runtime.reconcile(false);
  assert.equal(sends, 1);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_task_links").first())
      .n,
    1,
  );
});
