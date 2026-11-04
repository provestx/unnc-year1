// Disposable synthetic D1/R2 review records exercise business wiring only.
// They are neither production approval nor the blocked independent audit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Miniflare, NoOpLog } from "miniflare";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { modelReviewFixture } from "./fixtures/stage8-model-review-fixture.mjs";
export { ALICE, BOB } from "./fixtures/stage2-runtime-fixture.mjs";

const kinds = [
  "schema",
  "nativeIdentity",
  "privateResources",
  "backgroundRecovery",
  "completeBackupRestore",
  "permissionAudit",
  "sourceValidation",
];
// Mirrors the separately approved S6 initialization of an empty legacy pool,
// which the single daily ledger imports once. Missing state stays closed.
export const EMPTY_BUDGET_POOL = JSON.stringify({
  schemaVersion: "platform-ai-budget-v2",
  policyHash: "a".repeat(64),
  revision: 0,
  reservations: [],
});
export async function bootstrapFixture(
  t,
  { model = false, owner = false, runtime = "D1", budgetPool = false } = {},
) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {hasSiteMaintenance,readSiteMaintenance} from "./cloud/access/site-maintenance.ts";export * from "./cloud/production-bootstrap.ts";export * from "./cloud/production-authority.ts";export * from "./cloud/production-assembly.ts";export * from "./cloud/production-resource-bindings.ts";export * from "./cloud/production-admission.ts";export * from "./cloud/model-domain-bridges.ts";export * from "./cloud/model-request-proof.ts";export * from "./cloud/model-execution.ts";export * from "./cloud/production-model-ports.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime,
    enabled: false,
    origin: "https://synthetic-bootstrap.invalid",
  });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
    "0012-ai-daily-usage.sql",
    "0015-task-manual-material.sql",
  ])
    for (const statement of stage3SchemaPlan(name).statements)
      await f.DB.prepare(statement).run();
  if (budgetPool)
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES('stage2-budget:platform-ai-budget',?)",
      EMPTY_BUDGET_POOL,
    );
  if (owner) {
    await f.run("DELETE FROM account_profiles");
    await f.run("UPDATE auth_users SET username='provest' WHERE id=?", ALICE);
    await f.run("UPDATE auth_users SET username='destinyrr' WHERE id=?", BOB);
    for (const id of [ALICE, BOB])
      await f.run(
        "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
        id,
        JSON.stringify({
          ...api.emptyAccountData(),
          synthetic: true,
          privateOwner: id,
        }),
      );
  }
  const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: import.meta.dirname,
    encoding: "utf8",
  }).trim();
  const expiresAt = Date.now() + 3_600_000;
  const revision = crypto.randomUUID();
  const manifestHash = "a".repeat(64);
  const deploymentRevision = "phase15-synthetic-only";
  const native = {
    prepare: f.DB.prepare,
    batch: f.DB.batch,
    exec: f.DB.exec,
  };
  api.bindReleaseMaintenance(f.DB, {
    mode: "isolated-development",
    syntheticAccountIds: [ALICE, BOB],
    deploymentRevision,
  });
  const controller = api.createReleaseMaintenanceController(f.DB);
  const offlineAuthority = controller.authorize();
  await controller.initialize(offlineAuthority, {
    operationId: crypto.randomUUID(),
    revision,
    state: "closed",
    manifestHash,
  });
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('SYNTHETIC_ONLY')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Persist: false,
    r2Buckets: {
      ORIGINALS: "phase15-synthetic-originals",
      CLEAN: "phase15-synthetic-clean",
    },
    outboundService: () => {
      throw Error("EXTERNAL_NETWORK_FORBIDDEN");
    },
  });
  t.after(() => mf.dispose());
  const originals = await mf.getR2Bucket("ORIGINALS"),
    clean = await mf.getR2Bucket("CLEAN");
  const keysRead = [];
  const trackedOriginals = {
    get: async (key, ...args) => {
      keysRead.push(key);
      return originals.get(key, ...args);
    },
    put: originals.put.bind(originals),
    delete: originals.delete.bind(originals),
    list: originals.list.bind(originals),
  };
  let secretReads = 0;
  const freshEnv = (overrides = {}) => {
    const env = {
      ...f.env,
      STAGE2_ACCESS_ENABLED: "true",
      ACCOUNT_PREVIEW: undefined,
      ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
      MATERIAL_ORIGINALS: trackedOriginals,
      MATERIAL_CLEAN: clean,
      ...overrides,
    };
    Object.defineProperty(env, "GRADER_API_KEY", {
      get() {
        secretReads++;
        return "SYNTHETIC_NOT_A_REAL_CREDENTIAL";
      },
    });
    return env;
  };
  const env = freshEnv();
  const put = (key, value) =>
    originals.put("release-reviews/" + key, JSON.stringify(value));
  const evidenceRecord = async (kind, payload, binding) => {
    const digest = await api.releaseDigest(api.releaseCanonicalJson(payload));
    await put(`evidence/${kind}/${digest}.json`, {
      binding,
      evidence: payload,
    });
    return digest;
  };
  const review = {
    schemaVersion: "unnc-production-assembly-approval-v1",
    approvalId: "phase15-synthetic-assembly",
    sourceRevision,
    deploymentRevision,
    resourceIds: api.productionResourceIds,
    backgroundKind: "durable_outbox",
    initialClosedRevision: revision,
    manifestHash,
    schemaHash: await api.productionSchemaHash(f.DB),
    modelDispatch: "disabled",
    evidence: {},
    expiresAt,
  };
  for (const kind of kinds)
    review.evidence[kind] = await evidenceRecord(
      kind,
      {
        synthetic: true,
        kind,
        purpose: "offline-business-wiring",
        method:
          kind === "completeBackupRestore"
            ? "d1-export-restore"
            : kind === "permissionAudit"
              ? "review"
              : "verified",
        summary: "SYNTHETIC_ONLY: disposable D1/R2 business-wiring evidence",
      },
      { approvalId: review.approvalId, sourceRevision, manifestHash },
    );
  const deployment = {
    schemaVersion: "unnc-production-bootstrap-v1",
    sourceRevision,
    assemblyApprovalId: review.approvalId,
  };
  if (model) {
    const mr = await modelReviewFixture(api, sourceRevision);
    const approval = mr.approval();
    approval.evidence.checkedAt = new Date(Date.now() - 1_000).toISOString();
    approval.evidence.expiresAt = new Date(expiresAt).toISOString();
    approval.evidence.maxOutputTokens = 512;
    const modelBinding = { approvalId: approval.approvalId, sourceRevision };
    const inputEvidence = {
      synthetic: true,
      kind: "complete-input-bound",
      maxTokens: 10000,
    };
    const settlementEvidence = {
      synthetic: true,
      kind: "account-fee-proof",
      currency: "CNY",
    };
    const inputDigest = await api.releaseDigest(
      api.releaseCanonicalJson(inputEvidence),
    );
    const settlementDigest = await api.releaseDigest(
      api.releaseCanonicalJson(settlementEvidence),
    );
    approval.evidence.bound.evidenceSha256 = inputDigest;
    approval.evidence.settlement.evidenceSha256 = settlementDigest;
    approval.evidenceDigest = await api.requestHash(approval.evidence);
    await evidenceRecord("input_bound", inputEvidence, {
      ...modelBinding,
      evidenceDigest: approval.evidenceDigest,
    });
    await evidenceRecord("settlement", settlementEvidence, {
      ...modelBinding,
      evidenceDigest: approval.evidenceDigest,
    });
    await put(`model/${approval.approvalId}.json`, approval);
    const { timeZone, ...limits } = api.APPROVED_PLATFORM_AI_LIMITS;
    assert.equal(timeZone, "Asia/Shanghai");
    const policy = {
      ...limits,
      model: "deepseek-flash",
      // Constructor scope is synthetic; the production adapter derives actual
      // upload scope from the authenticated native job, never this seed UUID.
      intakeIds: [crypto.randomUUID()],
      expiresAt: new Date(expiresAt).toISOString(),
      maxCalls: 2,
      perCallCostMicros: 100_000,
      maxInputBytes: 256000,
      maxOutputTokens: 512,
    };
    deployment.model = {
      approvalId: approval.approvalId,
      templates: mr.templates,
      policy,
      outputTokens: { intake: 512, learning: 512 },
    };
    const roots = api.createProductionReviewReaders(trackedOriginals);
    const pair = await api.createProductionModelDomainPorts(env, {
      approvalId: approval.approvalId,
      sourceRevision,
      root: roots.model,
      templates: mr.templates,
      policy,
      identity: () => api.productionModelDomainServices(env).identity,
      materials: () => api.productionModelDomainServices(env).materials,
      readSettlement: roots.settlement,
      outputTokens: deployment.model.outputTokens,
    });
    const binding = await api.modelDomainPortsBinding(pair);
    const resources = await api.reviewedModelExecutorResourcesBinding(
      pair.executor,
      f.DB,
    );
    const budgetDigest = await api.releaseDigest(
      api.releaseCanonicalJson(resources),
    );
    const digest = await evidenceRecord(
      "modelExecution",
      { synthetic: true, kind: "same-d1-model-wiring" },
      {
        approvalId: review.approvalId,
        sourceRevision,
        manifestHash,
        bindingDigest: binding.digest,
        budgetDigest,
      },
    );
    review.modelDispatch = {
      kind: "reviewed",
      bindingDigest: binding.digest,
      budgetDigest,
      evidenceDigest: digest,
    };
  }
  const save = async () => {
    await put(`assembly/${review.approvalId}.json`, review);
    await put(`deployments/${sourceRevision}.json`, deployment);
  };
  await save();
  let ownerBinding;
  if (owner) {
    ownerBinding = {
      bindingRevision: "phase15-synthetic-owner",
      formerProvestAccountId: ALICE,
      destinyAccountId: BOB,
      evidenceRef: "synthetic:phase15-fixed-identities",
      aliasEnabled: true,
    };
    const input = {
      operationId: crypto.randomUUID(),
      expectedFormerLogin: "provest",
      expectedFormerDisplay: null,
      expectedDestinyDisplay: null,
    };
    const authority = await api.loadProductionAssemblyAuthority({
      database: f.DB,
      approvalId: review.approvalId,
      sourceRevision,
      resourceIds: review.resourceIds,
      root: api.createProductionReviewReaders(trackedOriginals).assembly,
    });
    const record = {
      format: "unnc-production-owner-operation-v1",
      approvalId: "phase15-synthetic-owner-activation",
      assemblyApprovalId: review.approvalId,
      assemblyDigest: api.productionAssemblyDigest(authority, f.DB),
      sourceRevision,
      databaseResourceId: review.resourceIds.database,
      permissionAuditDigest: review.evidence.permissionAudit,
      nativeIdentityDigest: review.evidence.nativeIdentity,
      completeBackupRestoreDigest: review.evidence.completeBackupRestore,
      verifiedBackupDigest: "e".repeat(64),
      binding: ownerBinding,
      maintenance: { revision, manifestHash, deploymentRevision },
      expiresAt,
      action: {
        kind: "activate",
        input,
        requestHash: await api.requestHash({ input, binding: ownerBinding }),
      },
    };
    await put(`owner/${record.approvalId}.json`, record);
    deployment.owner = { approvalId: record.approvalId, execute: "activate" };
    await save();
  }
  async function open() {
    const runtime = api.stage2Runtime(env);
    assert.ok(runtime);
    const authority = await api.loadProductionAssemblyAuthority({
      database: f.DB,
      approvalId: review.approvalId,
      sourceRevision,
      resourceIds: review.resourceIds,
      root: api.createProductionReviewReaders(trackedOriginals).assembly,
    });
    const input = {
      operationId: crypto.randomUUID(),
      expectedRevision: revision,
      revision: crypto.randomUUID(),
      manifestHash,
    };
    const action = {
      schemaVersion: "unnc-production-admission-action-v1",
      approvalId: "phase15-synthetic-open",
      resourceId: review.resourceIds.database,
      sourceRevision,
      assemblyDigest: api.productionAssemblyDigest(authority, f.DB),
      action: "open",
      inputDigest: await api.releaseDigest(
        api.releaseCanonicalJson({ action: "open", input }),
      ),
      expiresAt,
      checks: [
        {
          sql: "SELECT CASE WHEN (SELECT count(*) FROM auth_users)=2 THEN 1 ELSE 0 END",
          bindings: [],
        },
      ],
    };
    await put(`admission/${action.approvalId}.json`, action);
    await put(`admission-operations/${input.operationId}.json`, action);
    await api
      .reviewedProductionAdmissionController(env)
      .open(action.approvalId, input);
  }
  async function request(actor, route, { method = "GET", input, form } = {}) {
    const token = f.tokens.get(actor);
    return new Request(
      "https://synthetic-bootstrap.invalid" +
        (route.startsWith("/api") ? route : "/api/local/v2" + route),
      {
        method,
        headers: {
          Cookie: "__Host-workbench=" + token,
          ...(method === "POST"
            ? {
                Origin: "https://synthetic-bootstrap.invalid",
                "X-Workbench-CSRF": await api.tokenHash("csrf:" + token),
                ...(!form ? { "Content-Type": "application/json" } : {}),
              }
            : {}),
        },
        ...(method === "POST" ? { body: form ?? JSON.stringify(input) } : {}),
      },
    );
  }
  return {
    ...f,
    env,
    native,
    offlineAuthority,
    freshEnv,
    sourceRevision,
    review,
    deployment,
    save,
    put,
    originals,
    clean,
    keysRead,
    trackedOriginals,
    open,
    request,
    secretReads: () => secretReads,
    ownerBinding,
  };
}
