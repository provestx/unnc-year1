// Narrow functional assembly checks, not the blocked independent permission audit.
import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare, NoOpLog } from "miniflare";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";
import { modelReviewFixture } from "./fixtures/stage8-model-review-fixture.mjs";

async function setup(t, runtime = "SQLite", bootstrap = false) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-authority.ts";export * from "./cloud/production-assembly.ts";export * from "./cloud/production-admission.ts";export * from "./cloud/model-domain-bridges.ts";export * from "./cloud/model-request-proof.ts";export * from "./cloud/model-execution.ts";export * from "./cloud/learning/model-ledger.ts";',
  });
  const f = await runtimeFixture(t, { api, runtime, enabled: false });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements)
      await f.DB.prepare(sql).run();
  const binding = {
    mode: "isolated-development",
    syntheticAccountIds: [ALICE, BOB],
    deploymentRevision: "stage8-synthetic",
  };
  api.bindReleaseMaintenance(f.DB, binding);
  const controller = api.createReleaseMaintenanceController(f.DB);
  const initialization = {
    operationId: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    state: "closed",
    manifestHash: "a".repeat(64),
  };
  const snapshot = bootstrap
    ? {
        newRevision: initialization.revision,
        manifestHash: initialization.manifestHash,
      }
    : await controller.initialize(controller.authorize(), initialization);
  const env = {
    ...f.env,
    STAGE2_ACCESS_ENABLED: "true",
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
  };
  const mf = new Miniflare({
    modules: true,
    script:
      "export default {fetch(){return new Response('synthetic assembly')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: {
      ORIGINALS: "stage8-synthetic-original",
      CLEAN: "stage8-synthetic-clean",
    },
    r2Persist: false,
    outboundService: () => {
      throw Error("External assembly calls forbidden");
    },
  });
  t.after(() => mf.dispose());
  const originals = await mf.getR2Bucket("ORIGINALS"),
    clean = await mf.getR2Bucket("CLEAN");
  let time = 100;
  let missingEvidence = null;
  const actions = new Map();
  const operationApprovals = new Map();
  const admissionRoot = {
    async read(id) {
      return actions.has(id) ? structuredClone(actions.get(id)) : null;
    },
    async readOperation(id) {
      return operationApprovals.has(id)
        ? structuredClone(actions.get(operationApprovals.get(id)))
        : null;
    },
  };
  const kinds = [
    "schema",
    "nativeIdentity",
    "privateResources",
    "backgroundRecovery",
    "completeBackupRestore",
    "permissionAudit",
    "sourceValidation",
  ];
  let review = {
    schemaVersion: "unnc-production-assembly-approval-v1",
    approvalId: "synthetic-reviewed-composition",
    sourceRevision: "b".repeat(40),
    deploymentRevision: binding.deploymentRevision,
    resourceIds: {
      database: "synthetic-db",
      originals: "synthetic-originals",
      clean: "synthetic-clean",
      background: "synthetic-d1-outbox",
    },
    backgroundKind: "durable_outbox",
    initialClosedRevision: snapshot.newRevision,
    manifestHash: snapshot.manifestHash,
    schemaHash: await api.productionSchemaHash(f.DB),
    modelDispatch: "disabled",
    evidence: Object.fromEntries(
      kinds.map((kind, i) => [kind, String(i + 1).repeat(64)]),
    ),
    expiresAt: 1000,
  };
  const root = {
    async read(id) {
      return id === review.approvalId ? structuredClone(review) : null;
    },
    async readEvidence(kind, digest) {
      return kind === missingEvidence
        ? null
        : {
            kind,
            digest,
            approvalId: review.approvalId,
            sourceRevision: review.sourceRevision,
            manifestHash: review.manifestHash,
            method:
              kind === "completeBackupRestore"
                ? "d1-export-restore"
                : kind === "permissionAudit"
                  ? "review"
                  : "verified",
            summary: "SYNTHETIC_ONLY: isolated assembly evidence",
            ...(kind === "modelExecution" && review.modelDispatch !== "disabled"
              ? {
                  bindingDigest: review.modelDispatch.bindingDigest,
                  budgetDigest: review.modelDispatch.budgetDigest,
                }
              : {}),
          };
    },
  };
  const options = () => ({
    approvalId: review.approvalId,
    sourceRevision: review.sourceRevision,
    root,
    admissionRoot,
    databaseResourceId: "synthetic-db",
    originals: { resourceId: "synthetic-originals", bucket: originals },
    clean: { resourceId: "synthetic-clean", bucket: clean },
    background: { resourceId: "synthetic-d1-outbox", kind: "durable_outbox" },
    now: () => time,
    ...(bootstrap
      ? {
          bootstrap: {
            approvalId: "synthetic-bootstrap",
            input: initialization,
          },
        }
      : {}),
  });
  if (bootstrap) {
    const authority = await api.loadProductionAssemblyAuthority({
      database: f.DB,
      approvalId: review.approvalId,
      sourceRevision: review.sourceRevision,
      resourceIds: review.resourceIds,
      root,
      now: () => time,
    });
    const assemblyDigest = api.productionAssemblyDigest(authority, f.DB);
    actions.set("synthetic-bootstrap", {
      schemaVersion: "unnc-production-admission-action-v1",
      approvalId: "synthetic-bootstrap",
      resourceId: review.resourceIds.database,
      sourceRevision: review.sourceRevision,
      assemblyDigest,
      action: "initialize",
      inputDigest: await api.releaseDigest(
        api.releaseCanonicalJson({
          action: "initialize",
          input: initialization,
        }),
      ),
      expiresAt: 900,
      checks: [
        {
          sql: "SELECT CASE WHEN (SELECT count(*) FROM auth_users)=2 THEN 1 ELSE 0 END",
          bindings: [],
        },
      ],
    });
    operationApprovals.set(initialization.operationId, "synthetic-bootstrap");
  }
  return {
    ...f,
    env,
    root,
    options,
    review: () => review,
    changeReview: (x) => {
      review = x;
    },
    expire: () => {
      time = 1000;
    },
    setTime: (value) => {
      time = value;
    },
    missing: (x) => {
      missingEvidence = x;
    },
    controller,
    originals,
    clean,
    actions,
    admissionRoot,
    operationApprovals,
  };
}
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: reviewed wiring constructs actual modules once under closed native admission without synthetic fallback or a queue subscription`, async (t) => {
    const f = await setup(t, runtime);
    assert.equal(await f.api.ensureReviewedProductionRuntime(f.env), undefined);
    const before = (
      await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()
    ).n;
    f.api.registerReviewedProductionAssembly(f.env, f.options());
    await assert.rejects(
      f.api.ensureReviewedProductionRuntime(f.env, "e".repeat(40)),
      /admission closed/,
    );
    assert.equal(f.api.stage2Runtime(f.env), undefined);
    const [first, second] = await Promise.all([
      f.api.ensureReviewedProductionRuntime(f.env, f.review().sourceRevision),
      f.api.ensureReviewedProductionRuntime(f.env, f.review().sourceRevision),
    ]);
    assert.equal(first, second);
    assert.equal(f.api.stage2Runtime(f.env), first);
    await assert.rejects(
      f.api.ensureReviewedProductionRuntime(f.env, ""),
      /admission closed/,
    );
    assert.equal(
      await f.api.ensureReviewedProductionRuntime({ ...f.env }),
      undefined,
    );
    const response = await first.request(
      new Request(
        "https://synthetic-assembly.invalid/api/local/v2/intake/status?intakeId=11111111-1111-4111-8111-111111111111",
        { headers: { Cookie: "__Host-workbench=" + f.tokens.get(ALICE) } },
      ),
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("X-Stage2-Model-Mode"), "disabled");
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
      before,
    );
    await assert.rejects(
      first.process({
        kind: "parse",
        intakeId: ALICE,
        revision: "synthetic-revision",
        attempt: 0,
      }),
      /MAINTENANCE_CLOSED/,
    );
    f.expire();
    await assert.rejects(
      first.request(await f.request(ALICE, "/me")),
      /admission closed/,
    );
    await assert.rejects(first.reconcile(false), /admission closed/);
    assert.equal((await f.originals.list()).objects.length, 0);
    assert.equal((await f.clean.list()).objects.length, 0);
  });
}
test("absent independent evidence, altered review or schema drift leaves runtime unregistered", async (t) => {
  const f = await setup(t);
  f.missing("permissionAudit");
  f.api.registerReviewedProductionAssembly(f.env, f.options());
  await assert.rejects(
    f.api.ensureReviewedProductionRuntime(f.env),
    /admission closed/,
  );
  assert.equal(f.api.stage2Runtime(f.env), undefined);
  f.missing(null);
  const good = f.review();
  f.changeReview({ ...good, schemaHash: "f".repeat(64) });
  await assert.rejects(
    f.api.ensureReviewedProductionRuntime(f.env),
    /admission closed/,
  );
  assert.equal(f.api.stage2Runtime(f.env), undefined);
});

test("all seven evidence records retain method, source and digest bindings before registration", async (t) => {
  const f = await setup(t);
  f.api.registerReviewedProductionAssembly(f.env, f.options());
  for (const kind of Object.keys(f.review().evidence)) {
    f.missing(kind);
    await assert.rejects(
      f.api.ensureReviewedProductionRuntime(f.env),
      /admission closed/,
    );
    assert.equal(f.api.stage2Runtime(f.env), undefined);
  }
  f.missing(null);
  const read = f.root.readEvidence;
  for (const [kind, patch] of [
    ["schema", { method: "review" }],
    ["sourceValidation", { method: "waiver" }],
    ["completeBackupRestore", { method: "verified" }],
    ["permissionAudit", { method: "verified" }],
    ["nativeIdentity", { method: undefined }],
    ["privateResources", { summary: " " }],
    ["backgroundRecovery", { sourceRevision: "f".repeat(40) }],
    ["schema", { digest: "f".repeat(64) }],
    ["schema", { manifestHash: "f".repeat(64) }],
    ["schema", { approvalId: "different-synthetic-approval" }],
  ]) {
    f.root.readEvidence = async (name, digest) => ({
      ...(await read(name, digest)),
      ...(name === kind ? patch : {}),
    });
    await assert.rejects(
      f.api.ensureReviewedProductionRuntime(f.env),
      /admission closed/,
    );
    assert.equal(f.api.stage2Runtime(f.env), undefined);
  }
  f.root.readEvidence = async (kind, digest) => ({
    ...(await read(kind, digest)),
    ...(kind === "permissionAudit"
      ? {
          method: "waiver",
          summary: "SYNTHETIC_ONLY: explicit waiver, not an audit pass",
        }
      : {}),
  });
  assert.ok(await f.api.ensureReviewedProductionRuntime(f.env));
});

test("only an authentic reviewed pair with the same D1 pool and ledgers can enter an independently approved model blueprint; construction sends nothing", async (t) => {
  const f = await setup(t);
  const mr = await modelReviewFixture(f.api, f.review().sourceRevision);
  const modelRoot = await f.api.loadReviewedModelEvidenceRoot(mr.options());
  const modelAuthority = f.api.createReviewedModelProofAuthority(modelRoot);
  const store = new f.api.D1BudgetStateStore(f.DB);
  const { timeZone, ...limits } = f.api.APPROVED_PLATFORM_AI_LIMITS;
  assert.equal(timeZone, "Asia/Shanghai");
  const intakeId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const guard = new f.api.FiniteBudgetGuard({
    policy: {
      ...limits,
      model: "deepseek-flash",
      intakeIds: [intakeId],
      resourceScopes: [{ kind: "learning_session", id: sessionId }],
      expiresAt: new Date(999).toISOString(),
      maxCalls: 4,
      perCallCostMicros: 1000000,
      maxInputBytes: 256000,
      maxOutputTokens: 128,
    },
    store,
    now: () => new Date(mr.now()),
  });
  let sends = 0;
  const pair = f.api.createModelDomainBridges({
    authority: modelAuthority,
    execution: {
      store,
      guard,
      intakeLedger: new f.api.D1DraftAttemptLedger(f.DB),
      learningLedger: f.api.createReviewedLearningModelLedger({
        database: f.DB,
        transactionChecks: (start) => [
          {
            sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_users WHERE id=?) THEN 1 ELSE 0 END",
            bindings: [start.ownerId],
          },
        ],
      }),
      async transport() {
        sends++;
        throw Error("This construction test cannot dispatch");
      },
      async verifySettlement() {
        throw Error("This construction test cannot settle");
      },
      now: mr.now,
    },
    async revalidatePrepared() {
      throw Error("No execution is authorized by this wiring fixture");
    },
    async resolveIntake() {
      throw Error("No intake job is authorized by this wiring fixture");
    },
    async authorizeIntake() {
      throw Error("No intake egress is authorized by this wiring fixture");
    },
    learningEgress: {
      async authorize() {
        throw Error("No answer egress is authorized by this wiring fixture");
      },
    },
    learningValidator: f.api.strictGradeValidator,
    templates: { intake: mr.templates[0].id, learning: mr.templates[1].id },
    outputTokens: { intake: 128, learning: 128 },
    maxDomainBytes: 256000,
    permitTtlMs: 100,
  });
  const modelBinding = await f.api.modelDomainPortsBinding(pair);
  const resources = await f.api.reviewedModelExecutorResourcesBinding(
    pair.executor,
    f.DB,
  );
  f.changeReview({
    ...f.review(),
    modelDispatch: {
      kind: "reviewed",
      bindingDigest: modelBinding.digest,
      budgetDigest: await f.api.releaseDigest(
        f.api.releaseCanonicalJson(resources),
      ),
      evidenceDigest: "8".repeat(64),
    },
  });
  const options = { ...f.options(), modelDomainPorts: pair };
  const forged = { ...f.env };
  f.api.registerReviewedProductionAssembly(forged, {
    ...options,
    modelDomainPorts: { ...pair },
  });
  await assert.rejects(
    f.api.ensureReviewedProductionRuntime(forged),
    /MODEL_DISABLED/,
  );
  assert.equal(f.api.stage2Runtime(forged), undefined);
  await assert.rejects(
    f.api.reviewedModelExecutorResourcesBinding(pair.executor, { ...f.DB }),
    /MODEL_DISABLED/,
  );
  f.api.registerReviewedProductionAssembly(f.env, options);
  const runtime = await f.api.ensureReviewedProductionRuntime(f.env);
  assert.equal(f.api.stage2Runtime(f.env), runtime);
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
  assert.equal(sends, 0);
});
test("JSON authority clones, wrong DB handles and a production authority without its maintenance fence cannot construct a runtime", async (t) => {
  const f = await setup(t);
  const authority = await f.api.loadProductionAssemblyAuthority({
    database: f.DB,
    approvalId: f.review().approvalId,
    sourceRevision: f.review().sourceRevision,
    resourceIds: f.review().resourceIds,
    root: f.root,
    now: () => 100,
  });
  assert.throws(
    () => f.api.productionAssemblyReview(structuredClone(authority), f.DB),
    /admission closed/,
  );
  assert.throws(
    () => f.api.productionAssemblyReview(authority, { ...f.DB }),
    /admission closed/,
  );
  let constructed = 0;
  assert.throws(
    () =>
      f.api.createStage2Runtime(f.env, {
        createModules() {
          constructed++;
          throw Error("Unreachable unreviewed construction");
        },
      }),
    /UNAVAILABLE/,
  );
  assert.throws(
    () =>
      f.api.createStage2Runtime(f.env, {
        productionAuthority: authority,
        createModules() {
          constructed++;
          throw Error("Unreachable module construction");
        },
      }),
    /UNAVAILABLE/,
  );
  assert.equal(constructed, 0);
});
test("isolated environment, missing/aliased R2, plain root JSON and missing queue reject registration", async (t) => {
  const f = await setup(t);
  for (const options of [
    { ...f.options(), originals: undefined },
    { ...f.options(), clean: f.options().originals },
    { ...f.options(), root: { approved: true } },
    {
      ...f.options(),
      background: { resourceId: "synthetic-queue", kind: "queue" },
    },
  ])
    assert.throws(
      () => f.api.registerReviewedProductionAssembly(f.env, options),
      /admission closed/,
    );
  assert.throws(
    () =>
      f.api.registerReviewedProductionAssembly(
        { ...f.env, ACCOUNT_PREVIEW: "isolated-local" },
        f.options(),
      ),
    /admission closed/,
  );
  assert.equal(f.api.stage2Runtime(f.env), undefined);
});

async function approve(f, action, input, id = "synthetic-action-" + action) {
  const scope = f.api.reviewedProductionAssemblyScope(f.env);
  f.actions.set(id, {
    schemaVersion: "unnc-production-admission-action-v1",
    approvalId: id,
    resourceId: scope.resourceId,
    sourceRevision: scope.sourceRevision,
    assemblyDigest: scope.assemblyDigest,
    action,
    inputDigest: await f.api.releaseDigest(
      f.api.releaseCanonicalJson({ action, input }),
    ),
    expiresAt: 900,
    checks: [
      {
        sql: "SELECT CASE WHEN (SELECT count(*) FROM auth_users)=2 AND (SELECT count(*) FROM platform_owner)=0 AND (SELECT count(*) FROM platform_legacy_owner)=0 THEN 1 ELSE 0 END",
        bindings: [],
      },
    ],
  });
  f.operationApprovals.set(input.operationId, id);
  return id;
}
test("explicit separately approved bootstrap installs a confirmed closed receipt before module construction", async (t) => {
  const f = await setup(t, "SQLite", true);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM release_maintenance").first())
      .n,
    0,
  );
  f.api.registerReviewedProductionAssembly(f.env, f.options());
  await f.api.ensureReviewedProductionRuntime(f.env);
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM release_maintenance_operations",
      ).first()
    ).n,
    1,
  );
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
    0,
  );
});
test("a new Worker env can recover an already-open admission only from the exact independently approved immutable receipt", async (t) => {
  const f = await setup(t);
  f.api.registerReviewedProductionAssembly(f.env, f.options());
  await f.api.ensureReviewedProductionRuntime(f.env);
  const controller = f.api.reviewedProductionAdmissionController(f.env);
  const input = {
    operationId: crypto.randomUUID(),
    expectedRevision: f.review().initialClosedRevision,
    revision: crypto.randomUUID(),
    manifestHash: f.review().manifestHash,
  };
  await controller.open(await approve(f, "open", input), input);
  const restarted = { ...f.env };
  let runtime;
  await f.api.withMaintenanceEpoch(f.DB, async () => {
    f.api.registerReviewedProductionAssembly(restarted, f.options());
    runtime = await f.api.ensureReviewedProductionRuntime(restarted);
    await assert.rejects(
      f.DB.prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
        .bind("synthetic-old-binding", "{}")
        .run(),
      /MAINTENANCE_CLOSED/,
    );
  });
  assert.equal(
    await f.DB.prepare("SELECT * FROM workbench_snapshot WHERE id=?")
      .bind("synthetic-old-binding")
      .first(),
    null,
  );
  assert.equal(f.api.stage2Runtime(restarted), runtime);
  assert.equal(f.api.stage2Runtime(f.env), undefined);
  await assert.rejects(
    controller.open(
      await approve({ ...f, env: restarted }, "open", input),
      input,
    ),
    /UNAVAILABLE|FORBIDDEN/,
  );
  const bad = { ...f.env };
  const missingOperationRoot = { read: f.admissionRoot.read };
  f.api.registerReviewedProductionAssembly(bad, {
    ...f.options(),
    admissionRoot: missingOperationRoot,
  });
  await assert.rejects(
    f.api.ensureReviewedProductionRuntime(bad),
    /maintenance remains closed/,
  );
  assert.equal(f.api.stage2Runtime(bad), undefined);
});
test("a later accepted close receipt survives Worker restart after its action window ends while the assembly review remains valid", async (t) => {
  const f = await setup(t);
  f.api.registerReviewedProductionAssembly(f.env, f.options());
  await f.api.ensureReviewedProductionRuntime(f.env);
  const controller = f.api.reviewedProductionAdmissionController(f.env);
  const open = {
    operationId: crypto.randomUUID(),
    expectedRevision: f.review().initialClosedRevision,
    revision: crypto.randomUUID(),
    manifestHash: f.review().manifestHash,
  };
  await controller.open(await approve(f, "open", open), open);
  const close = {
    ...open,
    operationId: crypto.randomUUID(),
    expectedRevision: open.revision,
    revision: crypto.randomUUID(),
  };
  await controller.close(await approve(f, "close", close), close);
  f.setTime(950);
  const restarted = { ...f.env };
  f.api.registerReviewedProductionAssembly(restarted, f.options());
  const instance = await f.api.ensureReviewedProductionRuntime(restarted);
  assert.equal(f.api.stage2Runtime(restarted), instance);
  assert.equal(
    (await f.api.maintenanceSnapshot(f.DB)).revision,
    close.revision,
  );
  await assert.rejects(instance.reconcile(false), /MAINTENANCE_CLOSED/);
});
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: separate action approval opens exact epoch and scheduled durable-outbox processing consumes a real synthetic upload once`, async (t) => {
    const f = await setup(t, runtime);
    f.api.registerReviewedProductionAssembly(f.env, f.options());
    const instance = await f.api.ensureReviewedProductionRuntime(f.env);
    const controller = f.api.reviewedProductionAdmissionController(f.env);
    const input = {
      operationId: crypto.randomUUID(),
      expectedRevision: f.review().initialClosedRevision,
      revision: crypto.randomUUID(),
      manifestHash: f.review().manifestHash,
    };
    await assert.rejects(
      controller.open("missing-action", input),
      /maintenance remains closed/,
    );
    const action = await approve(f, "open", input);
    const receipt = await controller.open(action, input);
    assert.equal(receipt.state, "open");
    assert.deepEqual(await controller.open(action, input), receipt);
    assert.throws(
      () => f.api.createReleaseMaintenanceController(f.DB),
      /FORBIDDEN/,
    );
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "synthetic-only.pdf");
    form.set("file", new Blob([textPdf()]), "synthetic-only.pdf");
    const token = f.tokens.get(ALICE);
    const request = new Request(
      "https://synthetic-assembly.invalid/api/local/v2/intake/upload",
      {
        method: "POST",
        headers: {
          Cookie: "__Host-workbench=" + token,
          Origin: "https://synthetic-assembly.invalid",
          "X-Workbench-CSRF": await f.api.tokenHash("csrf:" + token),
        },
        body: form,
      },
    );
    const upload = await instance.request(request);
    assert.equal(upload.status, 200);
    const staged = await upload.json();
    assert.equal(staged.state, "staged");
    // Production scheduling follows the accepted D1 state, even with the old
    // development-only flag absent.
    assert.equal(f.env.STAGE2_MAINTENANCE_ENABLED, undefined);
    await f.api.reconcileScheduledStage2(f.env);
    const row = await f.DB.prepare(
      "SELECT state,payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(staged.intakeId)
      .first();
    assert.equal(row.state, "awaiting_confirmation");
    const parsed = JSON.parse(row.payload);
    assert.equal(parsed.pages.length, 1);
    assert.equal(Object.hasOwn(parsed.status, "modelJob"), false);
    const after = JSON.stringify(row);
    await instance.reconcile(false);
    assert.equal(
      JSON.stringify(
        await f.DB.prepare(
          "SELECT state,payload FROM material_intakes WHERE intake_id=?",
        )
          .bind(staged.intakeId)
          .first(),
      ),
      after,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_model_calls",
        ).first()
      ).n,
      0,
    );
    const closeInput = {
      operationId: crypto.randomUUID(),
      expectedRevision: receipt.newRevision,
      revision: crypto.randomUUID(),
      manifestHash: f.review().manifestHash,
    };
    await controller.close(await approve(f, "close", closeInput), closeInput);
    f.env.STAGE2_MAINTENANCE_ENABLED = "true";
    await f.api.reconcileScheduledStage2(f.env);
    await assert.rejects(instance.reconcile(false), /MAINTENANCE_CLOSED/);
  });
}

test("an action approval binds frozen input and actual atomic invariants; wrong input, expired or denied checks leave admission closed", async (t) => {
  const f = await setup(t);
  f.api.registerReviewedProductionAssembly(f.env, f.options());
  await f.api.ensureReviewedProductionRuntime(f.env);
  const controller = f.api.reviewedProductionAdmissionController(f.env);
  const input = {
    operationId: crypto.randomUUID(),
    expectedRevision: f.review().initialClosedRevision,
    revision: crypto.randomUUID(),
    manifestHash: f.review().manifestHash,
  };
  const action = await approve(f, "open", input);
  await assert.rejects(
    controller.open(action, { ...input, revision: crypto.randomUUID() }),
    /maintenance remains closed/,
  );
  const good = f.actions.get(action);
  f.actions.set(action, { ...good, expiresAt: 100 });
  await assert.rejects(
    controller.open(action, input),
    /maintenance remains closed/,
  );
  f.actions.set(action, {
    ...good,
    checks: [{ sql: "SELECT 0", bindings: [] }],
  });
  await assert.rejects(controller.open(action, input));
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
});
