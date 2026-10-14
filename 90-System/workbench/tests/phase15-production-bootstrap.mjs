// Actual isolated D1/R2 and synthetic HTTP/account-settlement responses only.
// These functional tests do not replace any production review or permission audit.
import test from "node:test";
import assert from "node:assert/strict";
import {
  bootstrapFixture,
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
  const original = JSON.parse(await (await f.originals.get(`release-reviews/evidence/${kind}/${originalDigest}.json`)).text());
  const valid = await readers.assembly.readEvidence(kind, originalDigest);
  assert.equal(valid.method, "review");
  assert.match(valid.summary, /SYNTHETIC_ONLY/);
  for (const patch of [{ method: "verified" }, { method: undefined }, { summary: " " }]) {
    const payload = { ...original.evidence, ...patch };
    const digest = await f.api.releaseDigest(f.api.releaseCanonicalJson(payload));
    await f.put(`evidence/${kind}/${digest}.json`, { ...original, evidence: payload });
    f.review.evidence[kind] = digest;
    await f.save();
    const env = f.freshEnv();
    await assert.rejects(f.api.registerProductionResourceBootstrap(env, f.sourceRevision), /admission closed/);
    assert.equal(f.api.stage2Runtime(env), undefined);
  }
  // Unhashed binding metadata cannot override the digest-bound report method.
  await f.put(`evidence/${kind}/${originalDigest}.json`, { ...original, binding: { ...original.binding, method: "waiver" } });
  assert.equal(await readers.assembly.readEvidence(kind, originalDigest), null);
  assert.equal(f.secretReads(), 0);
});

test("isolated complete bootstrap wires real HTTP port and same-D1 budget to edited confirmation; every unsanitized page stays blocked", async (t) => {
  const f = await bootstrapFixture(t, { model: true, owner: true });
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
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.method, "POST");
    assert.ok(options.signal instanceof AbortSignal);
    const body = JSON.parse(options.body);
    assert.equal(body.model, "deepseek-flash");
    assert.deepEqual(body.thinking, { type: "disabled" });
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
  assert.ifError(stubFailure);
  const status = await (
    await call(ALICE, "/intake/status?intakeId=" + staged.intakeId)
  ).json();
  assert.equal(
    sends,
    1,
    "Exactly one synthetic HTTP request must be dispatched",
  );
  assert.ok(
    f.keysRead.some((key) => key.startsWith("release-reviews/settlements/")),
    "Existing settlement reader must be reached",
  );
  assert.equal(status.state, "awaiting_confirmation");
  assert.equal(status.modelJob.state, "complete", JSON.stringify(status));
  assert.equal(status.draft.value.classification.courseId, COURSE_ID);
  assert.equal(status.draft.value.tasks.length, 1);
  assert.equal(sends, 1);
  assert.equal(f.secretReads(), 1);
  const pool = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
      ).first()
    ).payload,
  );
  assert.equal(pool.reservations.length, 1);
  assert.equal(pool.reservations[0].state, "consumed");
  assert.equal(pool.reservations[0].intakeId, staged.intakeId);
  const callLedger = await f.DB.prepare(
    "SELECT state,payload FROM material_model_calls",
  ).first();
  assert.equal(callLedger.state, "complete");
  assert.equal(JSON.parse(callLedger.payload).billing, "reported");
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
  assert.equal(
    (await (await call(ALICE, "/api/local/data")).json()).tasks[0].title,
    input.tasks[0].title,
  );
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
  const eligible = await (
    await call(ALICE, "/materials/eligibility", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        materialVersionId: receipt.materialVersionId,
      },
    })
  ).json();
  assert.equal(eligible.eligible, true);
  assert.deepEqual(eligible.availablePages, []);
  assert.equal(
    (
      await call(
        ALICE,
        `/materials/clean-page?materialVersionId=${receipt.materialVersionId}&page=1`,
      )
    ).status,
    503,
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
    1,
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
