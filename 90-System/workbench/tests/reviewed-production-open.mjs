// Entirely synthetic SQLite, R2 records and deployment responses. No network,
// credentials, production database or real model is used by these tests.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { stage2SchemaPlan } from "../scripts/stage2-schema-plan.mjs";
import {
  runReviewedProductionOpen,
  verifyDeployedProductionForOpen,
} from "../scripts/reviewed-open-execution.mjs";

const sourceRevision = "b".repeat(40);
const manifestHash = "a".repeat(64);
const versionId = "12345678-1111-4111-8111-111111111111";
const initialRevision = "11111111-1111-4111-8111-111111111111";
const kinds = [
  "schema",
  "nativeIdentity",
  "privateResources",
  "backgroundRecovery",
  "completeBackupRestore",
  "permissionAudit",
  "sourceValidation",
];

async function setup(t, { model = false, productionResources = false } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-authority.ts";export * from "./cloud/production-admission.ts";export * from "./cloud/production-open.ts";export {productionSchemaHash} from "./cloud/production-assembly.ts";export {createProductionReviewReaders,productionBootstrapResources} from "./cloud/production-bootstrap.ts";export {productionResourceIds} from "./cloud/production-resource-bindings.ts";',
  });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const name of [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0003-owner-task-content.sql",
    "migrations/0004-student-email.sql",
    "migrations/0005-password-reset.sql",
  ])
    sql.exec(
      fs.readFileSync(new URL("../cloud/" + name, import.meta.url), "utf8"),
    );
  for (const step of stage2SchemaPlan()) sql.exec(step.sql);
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
  ])
    for (const statement of stage3SchemaPlan(name).statements)
      sql.exec(statement);
  sql.exec(
    "CREATE TABLE synthetic_personal_answers(owner_id TEXT NOT NULL,answer TEXT NOT NULL)",
  );
  const database = sqliteDriver(sql);
  const values = new Map();
  const put = (key, value) =>
    values.set("release-reviews/" + key, JSON.stringify(value));
  const roots = api.createProductionReviewReaders({
    async get(key) {
      const value = values.get(key);
      return value === undefined
        ? null
        : {
            size: Buffer.byteLength(value),
            arrayBuffer: async () => Uint8Array.from(Buffer.from(value)).buffer,
          };
    },
  });
  const resourceIds = productionResources
    ? api.productionResourceIds
    : {
        database: "synthetic-db",
        originals: "synthetic-originals",
        clean: "synthetic-clean",
        background: "synthetic-db",
      };
  const review = {
    schemaVersion: "unnc-production-assembly-approval-v1",
    approvalId: "synthetic-open-assembly",
    sourceRevision,
    deploymentRevision: "synthetic-open",
    resourceIds,
    backgroundKind: "durable_outbox",
    initialClosedRevision: initialRevision,
    manifestHash,
    schemaHash: await api.productionSchemaHash(database),
    modelDispatch: "disabled",
    evidence: {},
    expiresAt: 10000,
  };
  const evidence = async (kind, extra = {}) => {
    const payload = {
      method:
        kind === "completeBackupRestore"
          ? "d1-export-restore"
          : kind === "permissionAudit"
            ? "review"
            : "verified",
      summary: "SYNTHETIC_ONLY",
      ...extra,
    };
    const digest = await api.releaseDigest(api.releaseCanonicalJson(payload));
    put(`evidence/${kind}/${digest}.json`, {
      binding: {
        approvalId: review.approvalId,
        sourceRevision,
        manifestHash,
        ...(kind === "modelExecution"
          ? { bindingDigest: "c".repeat(64), budgetDigest: "d".repeat(64) }
          : {}),
      },
      evidence: payload,
    });
    return digest;
  };
  for (const kind of kinds) review.evidence[kind] = await evidence(kind);
  const operation = {
    operationId: crypto.randomUUID(),
    expectedRevision: initialRevision,
    revision: crypto.randomUUID(),
    manifestHash,
  };
  const deployment = {
    schemaVersion: "unnc-production-bootstrap-v1",
    sourceRevision,
    assemblyApprovalId: review.approvalId,
    open: { approvalId: "synthetic-open-action", input: operation },
  };
  if (model) {
    deployment.model = {
      approvalId: "synthetic-model",
      templates: ["intake_draft", "private_learning_grade"].map((purpose) => ({
        id: purpose,
        purpose,
        text: "SYNTHETIC_ONLY",
      })),
      policy: {
        approvalId: "platform-ai-budget",
        currency: "CNY",
        model: "deepseek-flash",
        intakeIds: [initialRevision],
        expiresAt: "2027-01-31T23:59:59+08:00",
        maxCalls: 5,
        maxTotalCostMicros: 100000000,
        maxDailyCostMicros: 10000000,
        maxAcceptanceCostMicros: 20000000,
        perCallCostMicros: 100000,
        maxInputBytes: 256000,
        maxOutputTokens: 512,
      },
    };
    review.modelDispatch = {
      kind: "reviewed",
      bindingDigest: "c".repeat(64),
      budgetDigest: "d".repeat(64),
      evidenceDigest: await evidence("modelExecution"),
    };
  }
  put(`assembly/${review.approvalId}.json`, review);
  put(`deployments/${sourceRevision}.json`, deployment);
  let time = 100;
  const approve = async (action, input, id, expiresAt = 900) => {
    const checks = [{ sql: "SELECT 1", bindings: [] }];
    if (action === "open" && model)
      checks.push(await api.productionOpenBudgetCheck(deployment.model.policy));
    const record = {
      schemaVersion: "unnc-production-admission-action-v1",
      approvalId: id,
      resourceId: resourceIds.database,
      sourceRevision,
      assemblyDigest: await api.releaseDigest(api.releaseCanonicalJson(review)),
      action,
      inputDigest: await api.releaseDigest(
        api.releaseCanonicalJson({ action, input }),
      ),
      expiresAt,
      checks,
    };
    put(`admission/${id}.json`, record);
    put(`admission-operations/${input.operationId}.json`, record);
    return record;
  };
  const initialize = {
    operationId: crypto.randomUUID(),
    revision: initialRevision,
    state: "closed",
    manifestHash,
  };
  await approve("initialize", initialize, "synthetic-initialize", 200);
  await approve("open", operation, deployment.open.approvalId);
  const authority = await api.loadProductionAssemblyAuthority({
    database,
    approvalId: review.approvalId,
    sourceRevision,
    resourceIds,
    root: roots.assembly,
    now: () => time,
  });
  api.bindProductionReleaseMaintenance(database, authority);
  await api
    .createReviewedProductionAdmissionController({
      database,
      authority,
      root: roots.admission,
      now: () => time,
    })
    .initialize("synthetic-initialize", initialize);
  const calls = [];
  const execute = (extra = {}) =>
    api.executeReviewedProductionOpen({
      database,
      roots,
      sourceRevision,
      resourceIds,
      now: () => time,
      verifyDeployment: async () => {
        calls.push("deployment");
      },
      assertLease: async () => {
        calls.push("lease");
      },
      ...extra,
    });
  return {
    api,
    sql,
    database,
    values,
    deployment,
    review,
    put,
    execute,
    calls,
    setTime: (value) => {
      time = value;
    },
    async budget() {
      const check = await api.productionOpenBudgetCheck(
        deployment.model.policy,
      );
      sql.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
        check.bindings[1],
        JSON.stringify({
          schemaVersion: "platform-ai-budget-v2",
          policyHash: check.bindings[0],
          revision: 0,
          reservations: [],
        }),
      );
    },
  };
}

test("explicit executor verifies deployment and budget before approved open; ordinary writes then pass the maintenance fence", async (t) => {
  const f = await setup(t, { model: true });
  await assert.rejects(f.execute());
  assert.equal((await f.api.maintenanceSnapshot(f.database)).state, "closed");
  await f.budget();
  await assert.rejects(
    f.database
      .prepare(
        "INSERT INTO synthetic_personal_answers VALUES('synthetic-user','before')",
      )
      .run(),
    /MAINTENANCE_CLOSED/,
  );
  f.calls.length = 0;
  f.setTime(300); // Initialization approval has expired; open has its own window.
  const receipt = await f.execute();
  assert.equal(receipt.action, "open");
  assert.equal(receipt.state, "open");
  assert.deepEqual(f.calls, ["deployment", "deployment", "lease"]);
  await f.database
    .prepare(
      "INSERT INTO synthetic_personal_answers VALUES('synthetic-user','after')",
    )
    .run();
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM synthetic_personal_answers WHERE owner_id='synthetic-user'",
      )
      .get().n,
    1,
  );
});

test("complete operator wiring keeps a synthetic token in R2 children only and opens through the actual Wrangler D1 adapter", async (t) => {
  const f = await setup(t, { model: true, productionResources: true });
  await f.budget();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-open-wiring-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, "wrangler.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      name: "unncstudy-workbench",
      account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
      d1_databases: [
        {
          binding: "DB",
          database_name: "unncstudy-personal",
          database_id: f.review.resourceIds.database,
        },
      ],
    }),
    { mode: 0o600 },
  );
  // Mock only these named variables without reading any real process value.
  // Synthetic sentinels never reach a subprocess: execute below is in-memory.
  const syntheticToken = "SYNTHETIC_ONLY_R2_TOKEN";
  t.mock.property(process, "env", {
    PATH: process.env.PATH,
    CLOUDFLARE_API_TOKEN: syntheticToken,
    ...Object.fromEntries(
      [
        "CF_API_TOKEN",
        "CLOUDFLARE_API_KEY",
        "CF_API_KEY",
        "CLOUDFLARE_EMAIL",
        "CF_EMAIL",
      ].map((name) => [name, "SYNTHETIC_ONLY_UNUSED_ALIAS"]),
    ),
  });
  const calls = [];
  const execute = async (_file, args, options) => {
    const command = args.slice(1);
    const kind = command[0];
    calls.push(kind);
    for (const name of [
      "CF_API_TOKEN",
      "CLOUDFLARE_API_KEY",
      "CF_API_KEY",
      "CLOUDFLARE_EMAIL",
      "CF_EMAIL",
    ])
      assert.equal(options.env[name], undefined);
    assert.equal(
      options.env.CLOUDFLARE_API_TOKEN,
      kind === "r2" ? syntheticToken : undefined,
    );
    assert.equal(options.env.WRANGLER_WRITE_LOGS, "false");
    let result;
    if (kind === "r2") {
      assert.deepEqual(command.slice(0, 3), ["r2", "object", "get"]);
      const prefix = "unncstudy-private-originals/";
      assert.ok(command[3].startsWith(prefix));
      const value = f.values.get(command[3].slice(prefix.length));
      assert.notEqual(value, undefined);
      return { stdout: Buffer.from(value) };
    }
    if (kind === "deployments")
      result = [
        {
          created_on: "2026-10-15T17:00:00Z",
          versions: [{ version_id: versionId, percentage: 100 }],
        },
      ];
    else if (kind === "versions")
      result = {
        id: versionId,
        annotations: {
          "workers/tag": "1.0",
          "workers/message": `Approved code-only 1.0 ${sourceRevision}`,
        },
        resources: { bindings: bindings() },
      };
    else if (kind === "d1" && command[1] === "info")
      result = {
        uuid: f.review.resourceIds.database,
        name: "unncstudy-personal",
      };
    else if (kind === "d1" && command[1] === "execute") {
      const statements = command[command.indexOf("--command") + 1]
        .split(/\n;\n?/)
        .map((statement) => statement.trim())
        .filter(Boolean);
      f.sql.exec("BEGIN IMMEDIATE");
      try {
        result = statements.map((statement) => ({
          success: true,
          results: f.sql.prepare(statement).all(),
          meta: {
            changes: Number(f.sql.prepare("SELECT changes() n").get().n),
          },
        }));
        f.sql.exec("COMMIT");
      } catch (error) {
        f.sql.exec("ROLLBACK");
        throw error;
      }
    } else assert.fail("Unexpected synthetic command kind");
    return { stdout: Buffer.from(JSON.stringify(result)) };
  };
  const fetchImpl = async (url) => {
    assert.equal(
      String(url),
      "https://unncstudy.online/api/public/app-version",
    );
    return new Response(
      JSON.stringify({ version: "1.0", commit: sourceRevision }),
      {
        headers: {
          "X-Workbench-Version": "1.0",
          "X-Workbench-Commit": sourceRevision,
        },
      },
    );
  };
  const receipt = await runReviewedProductionOpen(
    configPath,
    {
      schemaVersion: "unnc-reviewed-production-open-v1",
      sourceRevision,
      expectedVersion: "1.0",
      expectedWorkerVersionId: versionId,
      leaseOwner: "synthetic-open-operator",
    },
    { execute, fetchImpl, now: () => 300 },
  );
  assert.equal(receipt.state, "open");
  assert.equal(receipt.operationId, f.deployment.open.input.operationId);
  assert.equal(
    f.sql.prepare("SELECT state FROM release_maintenance").get().state,
    "open",
  );
  assert.equal(
    f.sql.prepare("SELECT count(*) n FROM release_maintenance_operations").get()
      .n,
    2,
  );
  assert.equal(
    f.sql.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
    0,
  );
  assert.ok(
    ["r2", "d1", "deployments", "versions"].every((kind) =>
      calls.includes(kind),
    ),
  );
});

test("missing/expired approval, wrong deployment, unavailable lease and failed checks never open the closed epoch", async (t) => {
  for (const failure of [
    "missing",
    "expired",
    "deployment",
    "lease",
    "check",
    "operation-alias",
  ]) {
    await t.test(failure, async (t) => {
      const f = await setup(t);
      const key =
        "release-reviews/admission/" + f.deployment.open.approvalId + ".json";
      if (failure === "missing") f.values.delete(key);
      if (failure === "expired") f.setTime(900);
      if (failure === "check") {
        const record = JSON.parse(f.values.get(key));
        record.checks = [{ sql: "SELECT 0", bindings: [] }];
        f.values.set(key, JSON.stringify(record));
      }
      if (failure === "operation-alias")
        f.values.delete(
          "release-reviews/admission-operations/" +
            JSON.parse(
              f.sql.prepare("SELECT receipt FROM release_maintenance").get()
                .receipt,
            ).operationId +
            ".json",
        );
      const extra =
        failure === "deployment"
          ? {
              verifyDeployment: async () => {
                throw Error("wrong published deployment");
              },
            }
          : failure === "lease"
            ? {
                assertLease: async () => {
                  throw Error("lease lost");
                },
              }
            : {};
      await assert.rejects(f.execute(extra));
      assert.equal(
        f.sql.prepare("SELECT state FROM release_maintenance").get().state,
        "closed",
      );
      assert.equal(
        f.sql
          .prepare("SELECT count(*) n FROM release_maintenance_operations")
          .get().n,
        1,
      );
    });
  }
});

const bindings = () => [
  { name: "DB", type: "d1", id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6" },
  { name: "ASSETS", type: "assets" },
  { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
  ...[
    "REGISTRATION_PASSWORD_HASH",
    "LOGIN_PASSWORD_HASH",
    "SESSION_SECRET",
    "PREVIEW_PASSWORD_HASH",
    "GRADER_API_KEY",
  ].map((name) => ({ name, type: "secret_text" })),
  {
    name: "MATERIAL_ORIGINALS",
    type: "r2_bucket",
    bucket_name: "unncstudy-private-originals",
  },
  {
    name: "MATERIAL_CLEAN",
    type: "r2_bucket",
    bucket_name: "unncstudy-private-clean",
  },
  { name: "STAGE2_ACCESS_ENABLED", type: "plain_text", text: "true" },
  { name: "STAGE2_MAINTENANCE_ENABLED", type: "plain_text", text: "false" },
];
test("concrete operator verifier checks independently fetched exact 100% Worker, source annotation, bindings and public build", async () => {
  const commands = [];
  const options = {
    configPath: "/synthetic/config.json",
    sourceRevision,
    expectedVersion: "1.0",
    expectedWorkerVersionId: versionId,
  };
  const execute = async (_file, args, commandOptions) => {
    commands.push(args);
    assert.equal(commandOptions.env.CLOUDFLARE_API_TOKEN, undefined);
    return {
      stdout: Buffer.from(
        JSON.stringify(
          args[0] && args.includes("deployments")
            ? [
                {
                  created_on: "2026-10-15T17:00:00Z",
                  versions: [{ version_id: versionId, percentage: 100 }],
                },
              ]
            : {
                id: versionId,
                annotations: {
                  "workers/tag": "1.0",
                  "workers/message": `Approved code-only 1.0 ${sourceRevision}`,
                },
                resources: { bindings: bindings() },
              },
        ),
      ),
    };
  };
  const fetchImpl = async (url) =>
    new Response(
      new URL(url).pathname.endsWith("app-version")
        ? JSON.stringify({ version: "1.0", commit: sourceRevision })
        : "",
      {
        status: new URL(url).pathname === "/auth/login" ? 200 : 200,
        headers: {
          "X-Workbench-Version": "1.0",
          "X-Workbench-Commit": sourceRevision,
          "Content-Type": "application/json",
        },
      },
    );
  await verifyDeployedProductionForOpen({ ...options, execute, fetchImpl });
  assert.equal(commands.length, 2);
  for (const wrong of ["source", "traffic", "r2"]) {
    await assert.rejects(
      verifyDeployedProductionForOpen({
        ...options,
        fetchImpl,
        execute: async (file, args, commandOptions) => {
          const result = await execute(file, args, commandOptions);
          const value = JSON.parse(result.stdout);
          if (Array.isArray(value) && wrong === "traffic")
            value[0].versions[0].percentage = 50;
          if (!Array.isArray(value) && wrong === "source")
            value.annotations["workers/message"] =
              `Approved code-only 1.0 ${"e".repeat(40)}`;
          if (!Array.isArray(value) && wrong === "r2")
            value.resources.bindings = bindings().filter(
              (row) => row.name !== "MATERIAL_CLEAN",
            );
          return { stdout: Buffer.from(JSON.stringify(value)) };
        },
      }),
    );
  }
});
