// Explicit synthetic policies and isolated SQLite/D1 only. No real spending.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-offline-recovery-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/intake/budget.ts"; export * from "./cloud/intake/deepseek.ts"; export {IntakeRepository} from "./cloud/intake/repository.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "modules.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  FiniteBudgetGuard,
  D1BudgetStateStore,
  IntakeRepository,
  createDeepSeekDraftProvider,
  APPROVED_PLATFORM_AI_LIMITS,
} = await import(pathToFileURL(path.join(temp, "modules.mjs")));
const intakeId = "55555555-5555-4555-8555-555555555555";
const request = (extra = {}) => ({
  attemptId: crypto.randomUUID(),
  intakeId,
  model: "deepseek-flash",
  inputBytes: 500,
  maxOutputTokens: 100,
  ...extra,
});
const policy = (extra = {}) => ({
  approvalId: "synthetic-only-" + crypto.randomUUID(),
  currency: "XTS",
  model: "deepseek-flash",
  intakeIds: [intakeId],
  expiresAt: new Date(Date.now() + 600000).toISOString(),
  maxCalls: 4,
  maxTotalCostMicros: 80,
  perCallCostMicros: 40,
  maxInputBytes: 10000,
  maxOutputTokens: 100,
  ...extra,
});
const start = (r, p) => ({
  attemptId: r.attemptId,
  intakeId: r.intakeId,
  provider: "deepseek",
  model: r.model,
  startedAt: new Date().toISOString(),
  approvalId: p.approvalId,
  reservedCostMicros: p.perCallCostMicros,
  ...(r.operationId ? { operationId: r.operationId } : {}),
});
const result = (r, p, billing = "unknown") => ({
  ...start(r, p),
  finishedAt: new Date().toISOString(),
  durationMs: 0,
  outcome: "timeout",
  code: "UNAVAILABLE",
  billing,
  // Pure monetary CNY fixtures supply counts matching their synthetic charge;
  // absent usage is tested as unknown, never reported zero or a fixed refund.
  usage:
    billing === "reported" && p.currency === "CNY"
      ? {
          provider: "deepseek",
          model: "deepseek-flash",
          promptTokens: p.perCallCostMicros / 2,
          completionTokens: 0,
          totalTokens: p.perCallCostMicros / 2,
          cacheHitTokens: null,
          cacheMissTokens: null,
          reasoningTokens: null,
        }
      : null,
  providerRequestId: null,
});
const nullLedger = () => ({ async begin() {}, async finish() {} });
const read = (store, p) =>
  store.read(p.approvalId).then((raw) => JSON.parse(raw));

for (const runtime of ["SQLite", "D1"]) {
  test(
    runtime +
      ": two budget guards compete atomically for a finite total; legacy snapshot remains exact",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const p = policy();
      const store = new D1BudgetStateStore(f.DB);
      const before = await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='personal'",
      ).first();
      const one = new FiniteBudgetGuard({ policy: p, store });
      const two = new FiniteBudgetGuard({ policy: p, store });
      const approvals = await Promise.all([
        one.approveRequest(request()),
        two.approveRequest(request()),
        one.approveRequest(request()),
      ]);
      assert.equal(approvals.filter(Boolean).length, 2);
      const state = await read(store, p);
      assert.equal(state.reservations.length, 2);
      assert.equal(
        state.reservations.reduce((n, r) => n + r.reservedCostMicros, 0),
        80,
      );
      assert.deepEqual(
        await f.DB.prepare(
          "SELECT payload FROM workbench_snapshot WHERE id='personal'",
        ).first(),
        before,
      );
    },
  );
  test(
    runtime +
      ": lost reservation acknowledgement persists the cap; identical retry cannot double reserve",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const p = policy({ maxCalls: 1, maxTotalCostMicros: 40 });
      const store = new D1BudgetStateStore(f.DB);
      let lost = false;
      const wrapped = {
        read: store.read.bind(store),
        async compareAndSwap(...args) {
          const committed = await store.compareAndSwap(...args);
          if (committed && !lost) {
            lost = true;
            throw Error("Synthetic lost CAS response");
          }
          return committed;
        },
      };
      const guard = new FiniteBudgetGuard({ policy: p, store: wrapped });
      const r = request();
      await assert.rejects(guard.approveRequest(r));
      assert.equal(lost, true);
      assert.equal((await guard.approveRequest(r)).reservedCostMicros, 40);
      assert.equal(await guard.approveRequest(request()), null);
      assert.equal((await read(store, p)).reservations.length, 1);
      await assert.rejects(guard.approveRequest({ ...r, inputBytes: 501 }), {
        code: "IDEMPOTENCY_CONFLICT",
      });
    },
  );
  test(
    runtime +
      ": unknown and ledger failure keep reservation; settlement is exact and cannot manufacture a refund",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const p = policy({ maxTotalCostMicros: 40 });
      const store = new D1BudgetStateStore(f.DB);
      const guard = new FiniteBudgetGuard({ policy: p, store });
      const r = request({ operationId: crypto.randomUUID() });
      await guard.approveRequest(r);
      let unavailable = true;
      const ledger = guard.wrapLedger({
        async begin() {},
        async finish() {
          if (unavailable) throw Error("Synthetic ledger unavailable");
        },
      });
      await ledger.begin(start(r, p));
      const finished = result(r, p);
      await assert.rejects(ledger.finish(finished));
      assert.equal((await read(store, p)).reservations[0].state, "reserved");
      unavailable = false;
      await ledger.finish(finished);
      await ledger.finish(finished);
      assert.equal((await read(store, p)).reservations[0].state, "unknown");
      assert.equal(await guard.approveRequest(request()), null);
      await assert.rejects(
        ledger.finish({ ...finished, billing: "not_sent" }),
        { code: "IDEMPOTENCY_CONFLICT" },
      );
      assert.equal((await read(store, p)).reservations[0].state, "unknown");
      await assert.rejects(
        ledger.begin({ ...start(r, p), intakeId: crypto.randomUUID() }),
        { code: "UNAVAILABLE" },
      );
    },
  );
  test(
    runtime +
      ": known not-sent releases only cost, retains attempt bound; reported usage consumes conservative upper cost",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const p = policy({ maxTotalCostMicros: 40, maxCalls: 2 });
      const store = new D1BudgetStateStore(f.DB);
      const guard = new FiniteBudgetGuard({ policy: p, store });
      const ledger = guard.wrapLedger(nullLedger());
      const r = request();
      await guard.approveRequest(r);
      await ledger.finish(result(r, p, "not_sent"));
      const next = request();
      assert.ok(await guard.approveRequest(next));
      await ledger.finish(result(next, p, "reported"));
      const state = await read(store, p);
      assert.deepEqual(
        state.reservations.map((r) => r.state),
        ["not_sent", "consumed"],
      );
      assert.equal(await guard.approveRequest(request()), null);
    },
  );
}

test("budget defaults deny; scoped limits, policy revision and malformed persisted state cannot grant permission", async (t) => {
  const f = await runtimeFixture(t, { runtime: "SQLite" });
  const store = new D1BudgetStateStore(f.DB);
  const p = policy();
  assert.equal(await new FiniteBudgetGuard().approveRequest(request()), null);
  assert.equal(
    await new FiniteBudgetGuard({ policy: p }).approveRequest(request()),
    null,
  );
  for (const r of [
    request({ intakeId: crypto.randomUUID() }),
    request({ inputBytes: 10001 }),
    request({ maxOutputTokens: 101 }),
    request({ attemptId: undefined }),
    request({ ownerId: ALICE }),
  ])
    assert.equal(
      await new FiniteBudgetGuard({ policy: p, store }).approveRequest(r),
      null,
    );
  assert.equal(await store.read(p.approvalId), null);
  assert.equal(
    await new FiniteBudgetGuard({
      policy: { ...p, expiresAt: "2000-01-01T00:00:00Z" },
      store,
    }).approveRequest(request()),
    null,
  );
  assert.throws(
    () =>
      new FiniteBudgetGuard({ policy: { ...p, maxTotalCostMicros: 0 }, store }),
  );
  assert.throws(
    () =>
      new FiniteBudgetGuard({
        policy: { ...p, intakeIds: [intakeId, intakeId] },
        store,
      }),
  );
  const guard = new FiniteBudgetGuard({ policy: p, store });
  await guard.approveRequest(request());
  await assert.rejects(
    new FiniteBudgetGuard({
      policy: { ...p, maxInputBytes: 9999 },
      store,
    }).approveRequest(request()),
    { code: "UNAVAILABLE" },
  );
  const state = await read(store, p);
  state.reservations[0].reservedCostMicros = 1;
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    JSON.stringify(state),
    "stage2-budget:" + p.approvalId,
  );
  await assert.rejects(guard.approveRequest(request()), {
    code: "UNAVAILABLE",
  });
});

test("provider binds generated attempt to persistent guard/ledger before synthetic response; no policy or tampered not-sent result sends nothing", async (t) => {
  const f = await runtimeFixture(t, { runtime: "SQLite" });
  const p = policy({ maxCalls: 1, maxTotalCostMicros: 40 });
  const store = new D1BudgetStateStore(f.DB);
  const guard = new FiniteBudgetGuard({ policy: p, store });
  let sent = 0;
  let begun;
  const ledger = guard.wrapLedger({
    async begin(s) {
      begun = s;
    },
    async finish() {},
  });
  const draft = {
    schemaVersion: "unnc-stage2-v1",
    classification: {
      courseId: null,
      academicYear: null,
      term: null,
      officialWeek: null,
      materialType: "other",
      title: "Synthetic",
      confidence: "low",
      evidence: [],
    },
    tasks: [],
    warnings: [],
  };
  const live = {
    approvalGuard: guard.approveRequest,
    ledger,
    maxOutputTokens: 100,
    respond: async () => {
      sent++;
      const stored = await read(store, p);
      assert.equal(stored.reservations[0].attemptId, begun.attemptId);
      assert.ok(stored.reservations[0].dispatchedAt);
      return Response.json({
        model: "deepseek-flash",
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(draft) },
          },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
      });
    },
  };
  const input = {
    intakeId,
    operationId: crypto.randomUUID(),
    courses: [],
    extractedPages: [{ page: 1, text: "Synthetic source text." }],
  };
  assert.deepEqual(
    await createDeepSeekDraftProvider({
      mode: "synthetic",
      syntheticHttp: live,
    }).classify(input),
    draft,
  );
  assert.equal(sent, 1);
  assert.equal((await read(store, p)).reservations[0].state, "consumed");
  await assert.rejects(
    createDeepSeekDraftProvider({
      mode: "synthetic",
      syntheticHttp: live,
    }).classify(input),
    { code: "MODEL_DISABLED" },
  );
  await assert.rejects(
    createDeepSeekDraftProvider({
      mode: "synthetic",
      syntheticHttp: {
        ...live,
        approvalGuard: new FiniteBudgetGuard().approveRequest,
      },
    }).classify(input),
    { code: "MODEL_DISABLED" },
  );
  assert.equal(sent, 1);
  await assert.rejects(
    ledger.finish({
      ...result(
        {
          attemptId: begun.attemptId,
          intakeId,
          operationId: input.operationId,
        },
        p,
        "not_sent",
      ),
      outcome: "succeeded",
    }),
    { code: "UNAVAILABLE" },
  );
});

for (const runtime of ["SQLite", "D1"]) {
  test(
    runtime +
      ": maintenance rechecks a scanned orphan after a delayed create wins, preserving referenced original",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const batch = f.DB.batch.bind(f.DB);
      let released;
      let entered;
      const waiting = new Promise((r) => (entered = r));
      const gate = new Promise((r) => (released = r));
      t.after(() => released());
      f.DB.batch = async (statements) => {
        entered();
        await gate;
        return batch(statements);
      };
      const upload = f.upload(ALICE, textPdf(), "synthetic.pdf");
      await waiting;
      await f.run(
        "UPDATE material_intake_artifacts SET retention_until='2000-01-01T00:00:00Z'",
      );
      const prepare = f.DB.prepare.bind(f.DB);
      let raced = false;
      f.DB.prepare = (query) => {
        const statement = prepare(query);
        if (
          !query.startsWith(
            "SELECT artifact_id,private_ref FROM material_intake_artifacts a",
          )
        )
          return statement;
        return {
          bind(...values) {
            const bound = statement.bind(...values);
            return {
              async all() {
                const rows = await bound.all();
                raced = true;
                released();
                await upload;
                return rows;
              },
            };
          },
        };
      };
      await f.instance.reconcile(false);
      assert.equal(raced, true);
      assert.equal(f.objects.size, 1);
      assert.equal(
        (await prepare("SELECT state FROM material_intake_artifacts").first())
          .state,
        "temporary",
      );
      f.DB.prepare = prepare;
      f.DB.batch = batch;
      await f.flush();
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT count(*) n FROM material_originals",
          ).first()
        ).n,
        1,
      );
    },
  );
  test(
    runtime +
      ": maintenance claim wins before late create, deletion failure remains retryable and late references roll back",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const batch = f.DB.batch.bind(f.DB);
      let released;
      let entered;
      const waiting = new Promise((r) => (entered = r));
      const gate = new Promise((r) => (released = r));
      t.after(() => released());
      f.DB.batch = async (statements) => {
        entered();
        await gate;
        return batch(statements);
      };
      // Capture the public response rather than the success-only upload helper.
      const form = new FormData();
      form.set("contractVersion", "unnc-stage2-v1");
      form.set("operationId", crypto.randomUUID());
      form.set("filename", "synthetic.pdf");
      form.set("file", new Blob([textPdf()]), "synthetic.pdf");
      const upload = f.call(ALICE, "/intake/upload", { method: "POST", form });
      await waiting;
      await f.run(
        "UPDATE material_intake_artifacts SET retention_until='2000-01-01T00:00:00Z'",
      );
      const remove = f.storage.remove;
      f.storage.remove = async () => {
        throw Error("Synthetic delete failure");
      };
      await f.instance.reconcile(false);
      assert.equal(f.objects.size, 1);
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts",
          ).first()
        ).state,
        "cleanup_pending",
      );
      f.storage.remove = remove;
      await f.instance.reconcile(false);
      assert.equal(f.objects.size, 0);
      released();
      assert.equal((await upload).status, 503);
      f.DB.batch = batch;
      for (const table of [
        "material_intakes",
        "material_originals",
        "material_intake_operations",
      ])
        assert.equal(
          (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
          0,
        );
    },
  );
  test(
    runtime +
      ": publication after orphan SELECT prevents clean deletion; a claim write failure never touches storage",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const status = await f.upload();
      const confirmed = await f.call(ALICE, "/intake/confirm", {
        method: "POST",
        input: f.confirmation(status),
      });
      assert.equal(confirmed.status, 200);
      const receipt = await confirmed.json();
      const stored = JSON.parse(
        (await f.DB.prepare("SELECT payload FROM material_versions").first())
          .payload,
      );
      const bytes = textPdf();
      const hash = await f.api.bytesHash(bytes);
      const ref =
        "clean/" +
        receipt.materialVersionId +
        "/" +
        encodeURIComponent(stored.version.revision) +
        "/1/" +
        hash;
      const repo = new IntakeRepository(f.DB);
      const record = await repo.load(status.intakeId);
      // Existing clean objects remain subject to cleanup fences even though
      // personal confirmation no longer creates new clean artifacts.
      const id = crypto.randomUUID();
      await f.run(
        "INSERT INTO material_intake_artifacts(artifact_id,intake_id,owner_id,private_ref,retention_until,state,formal_ref) VALUES(?,?,?,?,?,'pending',NULL)",
        id,
        record.status.intakeId,
        record.ownerId,
        ref,
        record.status.retentionUntil,
      );
      await f.storage.put(ref, bytes);
      await f.run(
        "UPDATE material_intake_artifacts SET retention_until='2000-01-01T00:00:00Z' WHERE artifact_id=?",
        id,
      );
      const prepare = f.DB.prepare.bind(f.DB);
      let raced = false;
      f.DB.prepare = (query) => {
        const statement = prepare(query);
        if (
          !query.startsWith(
            "SELECT artifact_id,private_ref FROM material_intake_artifacts a",
          )
        )
          return statement;
        return {
          bind(...values) {
            const bound = statement.bind(...values);
            return {
              async all() {
                const rows = await bound.all();
                raced = true;
                stored.manifest.state = "ready";
                stored.manifest.pages[0] = {
                  page: 1,
                  state: "verified",
                  cleanRef: ref,
                  reason: null,
                };
                await prepare(
                  "UPDATE material_versions SET payload=? WHERE version_id=?",
                )
                  .bind(JSON.stringify(stored), receipt.materialVersionId)
                  .run();
                return rows;
              },
            };
          },
        };
      };
      await f.instance.reconcile(false);
      assert.equal(raced, true);
      assert.ok(f.objects.has(ref));
      f.DB.prepare = prepare;
      const orphan = crypto.randomUUID();
      const privateRef = "original/" + ALICE + "/" + orphan;
      await f.run(
        "INSERT INTO material_intake_artifacts VALUES(?,NULL,?,?,'2000-01-01T00:00:00Z','pending',NULL)",
        orphan,
        ALICE,
        privateRef,
      );
      await f.storage.put(privateRef, bytes);
      f.DB.prepare = (query) =>
        query.startsWith(
          "UPDATE material_intake_artifacts SET state='cleanup_pending' WHERE artifact_id=? AND private_ref=?",
        )
          ? {
              bind() {
                return {
                  async run() {
                    return { success: false, meta: { changes: 0 } };
                  },
                };
              },
            }
          : prepare(query);
      await f.instance.reconcile(false);
      assert.ok(f.objects.has(privateRef));
      f.DB.prepare = prepare;
    },
  );
  test(
    runtime +
      ": retired clean adapters stay unused; cleanup cannot claim a retained original and cancellation rolls back late confirmation",
    async (t) => {
      let cleanCalls = 0;
      const f = await runtimeFixture(t, {
        runtime,
        materialAdapters: {
          async prepareClean() {
            cleanCalls++;
            throw Error("Retired clean publication must not run");
          },
        },
      });
      const status = await f.upload();
      const original = JSON.parse(
        (
          await f.DB.prepare(
            "SELECT payload FROM material_originals WHERE original_id=?",
          )
            .bind(status.receipt.originalId)
            .first()
        ).payload,
      ).original;
      const bytes = Uint8Array.from(f.objects.get(original.privateStorageKey));
      const batch = f.DB.batch.bind(f.DB);
      let intercepted = false,
        claimed,
        cancelled;
      f.DB.batch = async (statements) => {
        f.DB.batch = batch;
        intercepted = true;
        await f.run(
          "UPDATE material_intake_artifacts SET retention_until='2000-01-01T00:00:00Z' WHERE artifact_id=?",
          original.originalId,
        );
        claimed = await new IntakeRepository(f.DB).claimOrphanArtifact(
          original.originalId,
          original.privateStorageKey,
          new Date().toISOString(),
        );
        cancelled = await f.call(ALICE, "/intake/cancel", {
          method: "POST",
          input: {
            contractVersion: "unnc-stage2-v1",
            operationId: crypto.randomUUID(),
            intakeId: status.intakeId,
            expectedRevision: status.revision,
          },
        });
        assert.equal(cancelled.status, 200, await cancelled.clone().text());
        cancelled = await cancelled.json();
        return batch(statements);
      };
      const failed = await f.call(ALICE, "/intake/confirm", {
        method: "POST",
        input: f.confirmation(status),
      });
      assert.ok([409, 503].includes(failed.status));
      assert.equal(intercepted, true);
      assert.equal(
        claimed,
        false,
        "An expired artifact with a retained original is not an orphan",
      );
      assert.equal(cleanCalls, 0);
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(original.originalId)
            .first()
        ).state,
        "temporary",
      );
      assert.deepEqual(f.objects.get(original.privateStorageKey), bytes);
      for (const table of [
        "material_versions",
        "material_contributors",
        "material_task_links",
        "account_task_content",
      ])
        assert.equal(
          (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
          0,
        );
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT count(*) n FROM material_upload_receipts WHERE committed_at IS NOT NULL",
          ).first()
        ).n,
        0,
      );
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT count(*) n FROM workbench_snapshot WHERE id LIKE 'site-tasks:%'",
          ).first()
        ).n,
        0,
      );
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intakes WHERE intake_id=?",
          )
            .bind(status.intakeId)
            .first()
        ).state,
        "cancelled",
      );
      const resume = await f.call(ALICE, "/intake/resume", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: cancelled.intakeId,
          expectedRevision: cancelled.revision,
        },
      });
      assert.equal(resume.status, 200, await resume.clone().text());
      await f.flush();
      const ready = await (
        await f.call(ALICE, "/intake/status?intakeId=" + status.intakeId)
      ).json();
      const retry = await f.call(ALICE, "/intake/confirm", {
        method: "POST",
        input: f.confirmation(ready),
      });
      assert.equal(retry.status, 200, await retry.clone().text());
      assert.equal(cleanCalls, 0);
      assert.deepEqual(f.objects.get(original.privateStorageKey), bytes);
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT state FROM material_intake_artifacts WHERE artifact_id=?",
          )
            .bind(original.originalId)
            .first()
        ).state,
        "formal",
      );
      assert.equal(
        await new IntakeRepository(f.DB).claimOrphanArtifact(
          original.originalId,
          original.privateStorageKey,
          new Date().toISOString(),
        ),
        false,
      );
    },
  );
}

// These numeric CNY scenarios mirror approved ceilings inside disposable DBs;
// they are not real reservations, credentials or provider calls.
const platformPolicy = (extra = {}) =>
  policy({
    ...APPROVED_PLATFORM_AI_LIMITS,
    expiresAt: "2030-01-01T00:00:00Z",
    maxCalls: 64,
    perCallCostMicros: 4_000_000,
    ...extra,
    // timeZone is a fixed accounting rule, not a caller-selectable policy field.
    timeZone: undefined,
  });
const cleanPlatformPolicy = (extra = {}) => {
  const p = platformPolicy(extra);
  delete p.timeZone;
  return p;
};
for (const runtime of ["SQLite", "D1"])
  test(
    runtime +
      ": one platform pool enforces Beijing day, includes acceptance within lifetime, and shares all resource reservations",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const other = crypto.randomUUID();
      const p = cleanPlatformPolicy({ intakeIds: [intakeId, other] });
      const store = new D1BudgetStateStore(f.DB);
      let clock = new Date("2026-10-13T15:59:00Z");
      const one = new FiniteBudgetGuard({
        policy: { ...p, intakeIds: [intakeId] },
        store,
        now: () => clock,
      });
      const two = new FiniteBudgetGuard({
        policy: { ...p, intakeIds: [other] },
        store,
        now: () => clock,
      });
      assert.equal(
        await one.approveRequest(request({ intakeId: other })),
        null,
      );
      assert.equal(await two.approveRequest(request({ intakeId })), null);
      const ledger = one.wrapLedger(nullLedger());
      const accept = async (guard, resource, stage = "acceptance") => {
        const r = request({ intakeId: resource, budgetStage: stage });
        assert.ok(await guard.approveRequest(r));
        await ledger.finish(result(r, p, "reported"));
      };
      await accept(one, intakeId);
      await accept(two, other);
      assert.equal(
        await two.approveRequest(
          request({ intakeId: other, budgetStage: "standard" }),
        ),
        null,
      );
      clock = new Date("2026-10-13T16:01:00Z");
      await accept(one, intakeId);
      await accept(two, other);
      clock = new Date("2026-10-14T16:01:00Z");
      await accept(one, intakeId);
      assert.equal(
        await two.approveRequest(
          request({ intakeId: other, budgetStage: "acceptance" }),
        ),
        null,
      );
      await accept(two, other, "standard");
      const stored = await read(store, p);
      assert.equal(
        stored.reservations.reduce((n, r) => n + r.reservedCostMicros, 0),
        24_000_000,
      );
      assert.equal(
        stored.reservations
          .filter((r) => r.budgetStage === "acceptance")
          .reduce((n, r) => n + r.reservedCostMicros, 0),
        20_000_000,
      );
    },
  );

test("platform lifetime does not reset on Beijing date rollover; approved ceilings cannot be raised or omitted", async (t) => {
  const f = await runtimeFixture(t, { runtime: "SQLite" });
  const p = cleanPlatformPolicy();
  const store = new D1BudgetStateStore(f.DB);
  let clock = new Date("2026-10-14T00:00:00Z");
  const guard = new FiniteBudgetGuard({ policy: p, store, now: () => clock });
  const ledger = guard.wrapLedger(nullLedger());
  for (let i = 0; i < 25; i++) {
    clock = new Date(Date.UTC(2026, 9, 14 + Math.floor(i / 2)));
    const r = request();
    assert.ok(await guard.approveRequest(r));
    await ledger.finish(result(r, p, "reported"));
  }
  clock = new Date("2027-01-01T00:00:00Z");
  assert.equal(await guard.approveRequest(request()), null);
  assert.equal(
    (await read(store, p)).reservations.reduce(
      (n, r) => n + r.reservedCostMicros,
      0,
    ),
    100_000_000,
  );
  for (const extra of [
    { approvalId: "per-user-wallet-is-forbidden" },
    { maxDailyCostMicros: 11_000_000 },
    { maxTotalCostMicros: 101_000_000 },
    { maxAcceptanceCostMicros: 21_000_000 },
    { maxDailyCostMicros: undefined },
    { maxAcceptanceCostMicros: undefined },
  ])
    assert.throws(
      () => new FiniteBudgetGuard({ policy: { ...p, ...extra }, store }),
      { code: "INVALID_INPUT" },
    );
});

test("D1: unresolved prior-day usage still holds today's allowance and the acceptance/lifetime pool", async (t) => {
  const f = await runtimeFixture(t, { runtime: "D1" });
  const p = cleanPlatformPolicy({ perCallCostMicros: 6_000_000 });
  const store = new D1BudgetStateStore(f.DB);
  let clock = new Date("2026-10-13T15:59:00Z");
  const guard = new FiniteBudgetGuard({ policy: p, store, now: () => clock });
  const r = request({ budgetStage: "acceptance" });
  assert.ok(await guard.approveRequest(r));
  await guard.wrapLedger(nullLedger()).finish(result(r, p));
  clock = new Date("2026-10-13T16:01:00Z");
  assert.equal(await guard.approveRequest(request()), null);
  assert.equal((await read(store, p)).reservations[0].state, "unknown");
});

for (const runtime of ["SQLite", "D1"]) {
  test(
    runtime +
      ": budget dispatch delayed past Beijing midnight cannot hide six yuan from send/settlement day",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const p = cleanPlatformPolicy({ perCallCostMicros: 6_000_000 });
      const store = new D1BudgetStateStore(f.DB);
      let clock = new Date("2026-10-13T15:59:59Z");
      const guard = new FiniteBudgetGuard({
        policy: p,
        store,
        now: () => clock,
      });
      const r = request();
      assert.ok(await guard.approveRequest(r));
      const ledger = guard.wrapLedger({
        async begin() {
          clock = new Date("2026-10-13T16:00:01Z");
        },
        async finish() {},
      });
      await ledger.begin(start(r, p));
      await ledger.beforeSend(start(r, p));
      await ledger.finish(result(r, p, "reported"));
      const row = (await read(store, p)).reservations[0];
      assert.equal(row.reservedAt, "2026-10-13T15:59:59.000Z");
      assert.equal(row.dispatchedAt, "2026-10-13T16:00:01.000Z");
      assert.equal(row.settledAt, "2026-10-13T16:00:01.000Z");
      assert.equal(row.state, "consumed");
      assert.equal(await guard.approveRequest(request()), null);
      await assert.rejects(ledger.beforeSend(start(r, p)), {
        code: "MODEL_DISABLED",
      });
      clock = new Date("2026-10-14T16:00:01Z");
      assert.ok(await guard.approveRequest(request()));
      assert.equal((await read(store, p)).reservations.length, 2);
    },
  );
  test(
    runtime +
      ": budget settlement delayed past midnight preserves both touched dates and an uncertain dispatch cannot refund",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const p = cleanPlatformPolicy({ perCallCostMicros: 6_000_000 });
      const store = new D1BudgetStateStore(f.DB);
      let clock = new Date("2026-10-13T15:59:59Z");
      const guard = new FiniteBudgetGuard({
        policy: p,
        store,
        now: () => clock,
      });
      const r = request();
      assert.ok(await guard.approveRequest(r));
      const ledger = guard.wrapLedger({
        async begin() {},
        async finish() {
          clock = new Date("2026-10-13T16:00:01Z");
        },
      });
      await ledger.begin(start(r, p));
      await ledger.beforeSend(start(r, p));
      await assert.rejects(ledger.finish(result(r, p, "not_sent")), {
        code: "UNAVAILABLE",
      });
      assert.equal((await read(store, p)).reservations[0].state, "reserved");
      assert.equal(await guard.approveRequest(request()), null);
      await ledger.finish(result(r, p, "reported"));
      assert.equal(await guard.approveRequest(request()), null);
      assert.equal(
        (await read(store, p)).reservations[0].settledAt,
        "2026-10-13T16:00:01.000Z",
      );
    },
  );
  test(
    runtime +
      ": budget pre-send expiry and lost dispatch acknowledgement prevent a second send",
    async (t) => {
      const f = await runtimeFixture(t, { runtime });
      const p = policy({ expiresAt: "2026-10-13T16:00:00Z" });
      const store = new D1BudgetStateStore(f.DB);
      let clock = new Date("2026-10-13T15:59:59Z");
      const guard = new FiniteBudgetGuard({
        policy: p,
        store,
        now: () => clock,
      });
      const r = request();
      assert.ok(await guard.approveRequest(r));
      const ledger = guard.wrapLedger({
        async begin() {
          clock = new Date("2026-10-13T16:00:01Z");
        },
        async finish() {},
      });
      await ledger.begin(start(r, p));
      await assert.rejects(ledger.beforeSend(start(r, p)), {
        code: "MODEL_DISABLED",
      });
      assert.equal((await read(store, p)).reservations[0].dispatchedAt, null);
      const p2 = policy();
      let lost = false;
      const wrappedStore = {
        read: store.read.bind(store),
        async compareAndSwap(...args) {
          const wrote = await store.compareAndSwap(...args);
          if (
            wrote &&
            JSON.parse(args[2]).reservations[0].dispatchedAt &&
            !lost
          ) {
            lost = true;
            throw Error("Synthetic lost dispatch acknowledgment");
          }
          return wrote;
        },
      };
      const second = new FiniteBudgetGuard({ policy: p2, store: wrappedStore });
      const next = request();
      assert.ok(await second.approveRequest(next));
      const nextLedger = second.wrapLedger(nullLedger());
      await nextLedger.begin(start(next, p2));
      await assert.rejects(nextLedger.beforeSend(start(next, p2)));
      await assert.rejects(nextLedger.beforeSend(start(next, p2)), {
        code: "MODEL_DISABLED",
      });
      await assert.rejects(nextLedger.finish(result(next, p2, "not_sent")), {
        code: "UNAVAILABLE",
      });
      assert.equal((await read(store, p2)).reservations[0].state, "reserved");
    },
  );
}

test("synthetic XTS or caller-supplied CNY approval cannot enable the real adapter or global fetch", async (t) => {
  const f = await runtimeFixture(t, { runtime: "SQLite" });
  const store = new D1BudgetStateStore(f.DB);
  const input = {
    intakeId,
    courses: [],
    extractedPages: [{ page: 1, text: "Synthetic" }],
  };
  const actualFetch = globalThis.fetch;
  let sent = 0;
  let approvals = 0;
  globalThis.fetch = async () => {
    sent++;
    throw Error("NO_NETWORK_ALLOWED");
  };
  t.after(() => {
    globalThis.fetch = actualFetch;
  });
  for (const p of [policy(), cleanPlatformPolicy()]) {
    const guard = new FiniteBudgetGuard({ policy: p, store });
    const provider = createDeepSeekDraftProvider({
      mode: "approved_live",
      live: {
        apiKey: "synthetic-no-real-key",
        approvalGuard: async (r) => {
          approvals++;
          return guard.approveRequest(r);
        },
        ledger: guard.wrapLedger(nullLedger()),
      },
    });
    await assert.rejects(provider.classify(input), { code: "MODEL_DISABLED" });
    assert.equal(await store.read(p.approvalId), null);
  }
  assert.equal(approvals, 0);
  assert.equal(sent, 0);
});
