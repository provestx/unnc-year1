// Synthetic local records test serialization only; no production approval,
// independent audit, SQL execution, credential access or model dispatch occurs.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPreparationOutputParent,
  loadProductionPreparationApi,
  prepareProductionReviews,
  writeProductionReviews,
} from "../scripts/prepare-production-reviews.mjs";
import {
  migrationSchemaHash,
  reviewedMigrationSteps,
} from "../scripts/production-migration-ledger.mjs";
import { expectedMigratedProductionSchema } from "../scripts/production-schema-preparation.mjs";

const app = path.resolve(import.meta.dirname, "..");
const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: app,
  encoding: "utf8",
}).trim();
const now = Date.parse("2026-10-15T08:00:00Z");
const clock = { now: () => now };
const manifestHash = "a".repeat(64);
const initialRevision = "11111111-1111-4111-8111-111111111111";
const operationId = "22222222-2222-4222-8222-222222222222";
const database = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const evidenceKinds = [
  "schema",
  "nativeIdentity",
  "privateResources",
  "backgroundRecovery",
  "completeBackupRestore",
  "permissionAudit",
  "sourceValidation",
];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const canonical = (value) =>
  JSON.stringify(value, function (_key, item) {
    return item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item;
  });
const objectDigest = (value) => digest(canonical(value));
const recordJson = (result, suffix) => {
  const record = result.records.find(
    (item) => item.key === "release-reviews/" + suffix,
  );
  assert.ok(record, "Missing local review record: " + suffix);
  return JSON.parse(record.bytes.toString("utf8"));
};

function fixture({ model = false } = {}) {
  const input = {
    sourceRevision,
    deployment: {
      schemaVersion: "unnc-production-bootstrap-v1",
      sourceRevision,
      assemblyApprovalId: "synthetic-stage9-assembly",
      bootstrap: {
        approvalId: "synthetic-stage9-initialize",
        input: {
          operationId,
          revision: initialRevision,
          state: "closed",
          manifestHash,
        },
      },
    },
    assembly: {
      schemaVersion: "unnc-production-assembly-approval-v1",
      approvalId: "synthetic-stage9-assembly",
      sourceRevision,
      deploymentRevision: "synthetic-stage9",
      resourceIds: {
        database,
        originals:
          "r2:b47e61f0f5f8d4c78c85f941a07ffa50:unncstudy-private-originals",
        clean: "r2:b47e61f0f5f8d4c78c85f941a07ffa50:unncstudy-private-clean",
        background: database,
      },
      backgroundKind: "durable_outbox",
      initialClosedRevision: initialRevision,
      manifestHash,
      schemaHash: "b".repeat(64),
      modelDispatch: "disabled",
      expiresAt: now + 60_000,
    },
    evidence: Object.fromEntries(
      evidenceKinds.map((kind) => [
        kind,
        {
          synthetic: true,
          method:
            kind === "completeBackupRestore"
              ? "d1-export-restore"
              : kind === "permissionAudit"
                ? "review"
                : "verified",
          summary: "SYNTHETIC_ONLY: serialization fixture for " + kind,
        },
      ]),
    ),
    admission: [
      {
        approval: {
          schemaVersion: "unnc-production-admission-action-v1",
          approvalId: "synthetic-stage9-initialize",
          resourceId: database,
          sourceRevision,
          action: "initialize",
          expiresAt: now + 60_000,
          // Retaining a denying check demonstrates that serialization does not
          // execute a check or turn the record into an accepted admission action.
          checks: [{ sql: "SELECT 0", bindings: [] }],
        },
        input: {
          operationId,
          revision: initialRevision,
          state: "closed",
          manifestHash,
        },
      },
    ],
  };
  if (model) {
    input.modelEvidence = {
      input_bound: {
        synthetic: true,
        summary: "SYNTHETIC_ONLY complete input evidence",
      },
      settlement: {
        synthetic: true,
        summary: "SYNTHETIC_ONLY settlement evidence",
      },
    };
    input.model = {
      schemaVersion: "unnc-reviewed-model-evidence-v1",
      approvalId: "synthetic-stage9-model",
      sourceRevision,
      evidence: {
        evidenceRef: "synthetic-stage9-model-facts",
        modelVersion: "SYNTHETIC_ONLY",
        priceVersion: "SYNTHETIC_ONLY",
        checkedAt: new Date(now - 1000).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
        purposes: ["intake_draft", "private_learning_grade"],
        bound: {
          kind: "hosted_complete_input",
          inputTokens: 10_000,
          completeAcceptedBillableInput: true,
          evidenceSha256: objectDigest(input.modelEvidence.input_bound),
        },
        settlement: {
          currency: "CNY",
          peakUncachedInputMicrosPerMillion: 2_000_000,
          peakOutputMicrosPerMillion: 8_000_000,
          outputIncludesReasoning: true,
          roundingQuantumMicros: 1,
          minimumChargeMicros: 0,
          fixedRequestChargeMicros: 0,
          noOtherChargesInSupportedScope: true,
          evidenceSha256: objectDigest(input.modelEvidence.settlement),
        },
        maxOutputTokens: 512,
      },
    };
    input.deployment.model = {
      approvalId: input.model.approvalId,
      templates: ["intake_draft", "private_learning_grade"].map((purpose) => ({
        id: "synthetic-stage9-" + purpose,
        purpose,
        text: "SYNTHETIC_ONLY JSON template: " + purpose,
      })),
      policy: {
        approvalId: "platform-ai-budget",
        currency: "CNY",
        model: "deepseek-flash",
        intakeIds: [initialRevision],
        expiresAt: new Date(now + 60_000).toISOString(),
        maxCalls: 2,
        maxTotalCostMicros: 100_000_000,
        maxDailyCostMicros: 10_000_000,
        maxAcceptanceCostMicros: 20_000_000,
        perCallCostMicros: 100_000,
        maxInputBytes: 256_000,
        maxOutputTokens: 512,
      },
      outputTokens: { intake: 512, learning: 512 },
    };
    input.evidence.modelExecution = {
      synthetic: true,
      summary: "SYNTHETIC_ONLY pre-supplied model wiring evidence",
    };
    input.assembly.modelDispatch = {
      kind: "reviewed",
      bindingDigest: "c".repeat(64),
      budgetDigest: "d".repeat(64),
      evidenceDigest: objectDigest(input.evidence.modelExecution),
    };
  }
  return input;
}

test("candidate schemas reject untracked and ignored source shadows", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-review-candidate-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const fixtureApp = path.join(temp, "90-System/workbench");
  const scripts = path.join(fixtureApp, "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  for (const name of [
    "prepare-production-reviews.mjs",
    "production-migration-ledger.mjs",
    "production-schema-preparation.mjs",
    "stage6-production-package.mjs",
    "stage3-schema-plan.mjs",
  ])
    fs.copyFileSync(path.join(app, "scripts", name), path.join(scripts, name));
  for (const name of ["cloud", "lib"]) {
    fs.mkdirSync(path.join(fixtureApp, name));
    fs.writeFileSync(path.join(fixtureApp, name, "source.ts"), "export {};\n");
  }
  fs.writeFileSync(
    path.join(temp, ".gitignore"),
    "90-System/workbench/cloud/*.tsx\n",
  );
  const git = (args) =>
    execFileSync("git", args, { cwd: temp, encoding: "utf8" }).trim();
  git(["init", "--quiet"]);
  git([
    "add",
    ".gitignore",
    "90-System/workbench/cloud",
    "90-System/workbench/lib",
  ]);
  git([
    "-c",
    "user.name=Synthetic test",
    "-c",
    "user.email=synthetic@example.invalid",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "--quiet",
    "-m",
    "Synthetic source fixture",
  ]);
  const revision = git(["rev-parse", "HEAD"]);
  const { assertProductionPreparationCandidate } = await import(
    pathToFileURL(path.join(scripts, "prepare-production-reviews.mjs")).href
  );
  assert.doesNotThrow(() => assertProductionPreparationCandidate(revision));
  for (const name of ["lib/stage2-contracts.tsx", "cloud/source.tsx"]) {
    const shadow = path.join(fixtureApp, name);
    fs.writeFileSync(shadow, "throw new Error('unreviewed shadow');\n");
    if (name.startsWith("cloud/"))
      assert.equal(git(["check-ignore", shadow]), shadow);
    assert.throws(() => assertProductionPreparationCandidate(revision));
    fs.unlinkSync(shadow);
  }
  assert.doesNotThrow(() => assertProductionPreparationCandidate(revision));
});

test("local review preparation binds one exact source, payload hashes and both admission indexes without mutating inputs", async () => {
  const input = fixture();
  const before = structuredClone(input);
  const result = await prepareProductionReviews(input, clock);
  assert.deepEqual(Object.keys(result).sort(), ["records", "sourceRevision"]);
  assert.equal(result.sourceRevision, sourceRevision);
  assert.equal(result.records.length, 11);
  assert.equal(
    new Set(result.records.map((item) => item.key)).size,
    result.records.length,
  );
  for (const record of result.records) {
    assert.match(record.key, /^release-reviews\/[A-Za-z0-9_.:/-]+\.json$/);
    assert.ok(Buffer.isBuffer(record.bytes));
    assert.equal(record.size, record.bytes.length);
    assert.equal(record.sha256, digest(record.bytes));
    assert.ok(record.size > 0 && record.size <= 256_000);
  }
  const assembly = recordJson(
    result,
    "assembly/" + input.assembly.approvalId + ".json",
  );
  for (const kind of evidenceKinds) {
    assert.equal(assembly.evidence[kind], objectDigest(input.evidence[kind]));
    const record = recordJson(
      result,
      `evidence/${kind}/${assembly.evidence[kind]}.json`,
    );
    assert.deepEqual(record.evidence, input.evidence[kind]);
    assert.deepEqual(record.binding, {
      approvalId: assembly.approvalId,
      sourceRevision,
      manifestHash,
    });
  }
  const admission = recordJson(
    result,
    "admission/synthetic-stage9-initialize.json",
  );
  assert.equal(admission.assemblyDigest, objectDigest(assembly));
  assert.equal(
    admission.inputDigest,
    objectDigest({ action: "initialize", input: input.admission[0].input }),
  );
  assert.deepEqual(admission.checks, [{ sql: "SELECT 0", bindings: [] }]);
  assert.deepEqual(
    recordJson(result, `admission-operations/${operationId}.json`),
    admission,
  );
  assert.deepEqual(
    recordJson(result, `deployments/${sourceRevision}.json`),
    input.deployment,
  );
  assert.deepEqual(input, before);
  assert.deepEqual(await prepareProductionReviews(input, clock), result);
});

test("missing evidence, unsupported methods, wrong bindings, stale records and duplicate operations are rejected", async () => {
  const changes = [
    (f) => delete f.evidence.permissionAudit,
    (f) => {
      f.evidence.permissionAudit.method = "verified";
    },
    (f) => {
      f.evidence.completeBackupRestore.method = "verified";
    },
    (f) => {
      f.evidence.schema.summary = " ";
    },
    (f) => {
      f.evidence.schema.extraReport = "x".repeat(256_000);
    },
    (f) => {
      f.assembly.approvalId = f.deployment.assemblyApprovalId = "x".repeat(121);
    },
    (f) => {
      f.assembly.sourceRevision = "e".repeat(40);
    },
    (f) => {
      f.deployment.sourceRevision = "e".repeat(40);
    },
    (f) => {
      f.deployment.assemblyApprovalId = "different-assembly";
    },
    (f) => {
      f.assembly.expiresAt = now;
    },
    (f) => {
      f.admission[0].approval.expiresAt = now;
    },
    (f) => {
      f.admission[0].approval.resourceId = "different-database";
    },
    (f) => {
      f.admission[0].input.state = "open";
    },
    (f) => {
      f.admission[0].input.revision = operationId;
    },
    (f) => {
      f.admission[0].input.manifestHash = "e".repeat(64);
    },
    (f) => {
      f.admission[0].approval.checks = [];
    },
    (f) => {
      f.admission[0].approval.checks[0].sql = "DELETE FROM auth_users";
    },
    (f) => f.admission.push(structuredClone(f.admission[0])),
    (f) => {
      f.admission = [];
    },
    (f) => {
      f.unreviewedExtra = true;
    },
  ];
  for (const change of changes) {
    const input = fixture();
    change(input);
    await assert.rejects(prepareProductionReviews(input, clock));
  }
  await assert.rejects(
    prepareProductionReviews(
      { ...fixture(), sourceRevision: "f".repeat(40) },
      clock,
    ),
  );
  await assert.rejects(prepareProductionReviews(fixture(), { now: () => NaN }));
  let calls = 0;
  await assert.rejects(
    prepareProductionReviews(fixture(), {
      now: () => now + (calls++ ? 60_000 : 0),
    }),
  );
});

test("model preparation hashes actual templates and independent payloads while preserving supplied wiring evidence", async () => {
  const input = fixture({ model: true });
  const result = await prepareProductionReviews(input, clock);
  const approval = recordJson(
    result,
    "model/" + input.model.approvalId + ".json",
  );
  assert.equal(approval.evidenceDigest, objectDigest(input.model.evidence));
  assert.deepEqual(
    approval.templates,
    input.deployment.model.templates.map(({ id, purpose, text }) => ({
      id,
      purpose,
      sha256: digest(Buffer.from(text)),
    })),
  );
  for (const [kind, sha] of [
    ["input_bound", input.model.evidence.bound.evidenceSha256],
    ["settlement", input.model.evidence.settlement.evidenceSha256],
  ]) {
    const evidence = recordJson(result, `evidence/${kind}/${sha}.json`);
    assert.deepEqual(evidence.binding, {
      approvalId: input.model.approvalId,
      sourceRevision,
      evidenceDigest: approval.evidenceDigest,
    });
    assert.deepEqual(evidence.evidence, input.modelEvidence[kind]);
  }
  assert.deepEqual(
    recordJson(result, "assembly/" + input.assembly.approvalId + ".json")
      .modelDispatch,
    input.assembly.modelDispatch,
  );
});

test("G2 binds one separately approved open to the deployed locator and preserves denying checks alongside the atomic budget check", async () => {
  const input = fixture({ model: true });
  const entry = {
    approval: {
      ...input.admission[0].approval,
      approvalId: "synthetic-stage9-open",
      action: "open",
    },
    input: {
      operationId: "44444444-4444-4444-8444-444444444444",
      expectedRevision: initialRevision,
      revision: "55555555-5555-4555-8555-555555555555",
      manifestHash,
    },
  };
  input.admission.push(entry);
  input.deployment.open = {
    approvalId: entry.approval.approvalId,
    input: structuredClone(entry.input),
  };
  const before = structuredClone(input);
  const result = await prepareProductionReviews(input, clock);
  const record = recordJson(
    result,
    "admission/" + entry.approval.approvalId + ".json",
  );
  const api = await loadProductionPreparationApi();
  assert.deepEqual(record.checks, [
    ...entry.approval.checks,
    await api.productionOpenBudgetCheck(input.deployment.model.policy),
  ]);
  assert.equal(
    record.assemblyDigest,
    objectDigest(
      recordJson(result, "assembly/" + input.assembly.approvalId + ".json"),
    ),
  );
  assert.equal(
    record.inputDigest,
    objectDigest({ action: "open", input: entry.input }),
  );
  assert.deepEqual(
    recordJson(
      result,
      "admission-operations/" + entry.input.operationId + ".json",
    ),
    record,
  );
  assert.deepEqual(input, before);
  for (const change of [
    (f) => {
      delete f.deployment.open;
    },
    (f) => {
      f.deployment.open.approvalId = "unapproved-open";
    },
    (f) => {
      f.deployment.open.input.revision = operationId;
    },
    (f) => {
      f.admission[1].input.expectedRevision = operationId;
      f.deployment.open.input.expectedRevision = operationId;
    },
    (f) => {
      f.admission[1].input.revision = initialRevision;
      f.deployment.open.input.revision = initialRevision;
    },
    (f) => {
      f.admission[1].approval.expiresAt = now;
    },
    (f) => {
      f.admission.splice(1);
    },
  ]) {
    const invalid = structuredClone(input);
    change(invalid);
    await assert.rejects(prepareProductionReviews(invalid, clock));
  }
});

test("actual production readers consume generated deployment, assembly, admission and model records through a read-only bucket", async () => {
  const api = await loadProductionPreparationApi();
  for (const model of [false, true]) {
    const input = fixture({ model });
    for (const [action, operationId] of [
      ["close", "33333333-3333-4333-8333-333333333333"],
      ["open", "44444444-4444-4444-8444-444444444444"],
    ])
      input.admission.push({
        approval: {
          ...input.admission[0].approval,
          approvalId: "synthetic-stage9-" + action,
          action,
        },
        input: {
          operationId,
          expectedRevision: initialRevision,
          revision: operationId,
          manifestHash,
        },
      });
    input.deployment.open = {
      approvalId: input.admission.at(-1).approval.approvalId,
      input: structuredClone(input.admission.at(-1).input),
    };
    const result = await prepareProductionReviews(input, clock);
    const stored = new Map(
      result.records.map(({ key, bytes }) => [key, Uint8Array.from(bytes)]),
    );
    const keysRead = [];
    const bucket = Object.freeze({
      async get(key) {
        keysRead.push(key);
        const bytes = stored.get(key);
        return bytes
          ? {
              size: bytes.byteLength,
              arrayBuffer: async () => bytes.slice().buffer,
            }
          : null;
      },
    });
    const readers = api.createProductionReviewReaders(bucket);
    assert.deepEqual(
      await readers.deployment(sourceRevision),
      input.deployment,
    );
    const assembly = recordJson(
      result,
      "assembly/" + input.assembly.approvalId + ".json",
    );
    assert.deepEqual(
      await readers.assembly.read(assembly.approvalId),
      assembly,
    );
    for (const kind of evidenceKinds) {
      assert.deepEqual(
        await readers.assembly.readEvidence(kind, assembly.evidence[kind]),
        {
          approvalId: assembly.approvalId,
          sourceRevision,
          manifestHash,
          kind,
          digest: assembly.evidence[kind],
          method: input.evidence[kind].method,
          summary: input.evidence[kind].summary,
        },
      );
    }
    for (const entry of input.admission) {
      const admission = recordJson(
        result,
        "admission/" + entry.approval.approvalId + ".json",
      );
      assert.equal(admission.action, entry.approval.action);
      assert.deepEqual(
        await readers.admission.read(admission.approvalId),
        admission,
      );
      assert.deepEqual(
        await readers.admission.readOperation(entry.input.operationId),
        admission,
      );
    }
    if (model) {
      const approval = recordJson(
        result,
        "model/" + input.model.approvalId + ".json",
      );
      assert.deepEqual(await readers.model.read(approval.approvalId), approval);
      for (const [kind, sha] of [
        ["input_bound", approval.evidence.bound.evidenceSha256],
        ["settlement", approval.evidence.settlement.evidenceSha256],
      ]) {
        assert.deepEqual(await readers.model.readEvidence(kind, sha), {
          approvalId: approval.approvalId,
          sourceRevision,
          evidenceDigest: approval.evidenceDigest,
          kind,
          digest: sha,
        });
      }
      const execution = assembly.modelDispatch;
      assert.deepEqual(
        await readers.assembly.readEvidence(
          "modelExecution",
          execution.evidenceDigest,
        ),
        {
          approvalId: assembly.approvalId,
          sourceRevision,
          manifestHash,
          bindingDigest: execution.bindingDigest,
          budgetDigest: execution.budgetDigest,
          kind: "modelExecution",
          digest: execution.evidenceDigest,
        },
      );
    }
    assert.ok(keysRead.length > 0 && keysRead.every((key) => stored.has(key)));
    assert.deepEqual(Object.keys(bucket), ["get"]);
  }
});

test("model records reject missing proof payloads, mismatched hashes, stale facts and unsupported templates", async () => {
  const changes = [
    (f) => delete f.modelEvidence.settlement,
    (f) => delete f.model,
    (f) => delete f.evidence.modelExecution,
    (f) => {
      f.model.sourceRevision = "e".repeat(40);
    },
    (f) => {
      f.model.evidence.bound.evidenceSha256 = "e".repeat(64);
    },
    (f) => {
      f.model.evidence.expiresAt = new Date(now).toISOString();
    },
    (f) => {
      f.model.evidence.checkedAt = new Date(now + 1).toISOString();
    },
    (f) => {
      f.model.evidence.purposes = ["intake_draft", "intake_draft"];
    },
    (f) => {
      f.deployment.model.templates[1].id = f.deployment.model.templates[0].id;
    },
    (f) => {
      f.deployment.model.templates[1].purpose = "intake_draft";
    },
    (f) => {
      f.deployment.model.templates[0].text = "x".repeat(32_001);
    },
    (f) => {
      f.assembly.modelDispatch.evidenceDigest = "e".repeat(64);
    },
    (f) => {
      f.assembly.modelDispatch = "disabled";
    },
    (f) => {
      f.deployment.model.outputTokens.intake = 513;
    },
    (f) => {
      f.deployment.model.policy.maxOutputTokens = 511;
    },
    (f) => {
      f.deployment.model.policy.perCallCostMicros = 100_000_001;
    },
    (f) => {
      f.deployment.model.policy.intakeIds = [];
    },
    (f) => {
      f.deployment.model.policy.intakeIds.push(initialRevision);
    },
  ];
  for (const change of changes) {
    const input = fixture({ model: true });
    change(input);
    await assert.rejects(prepareProductionReviews(input, clock));
  }
  // Keep each digest valid so rejection specifically exercises empty evidence,
  // rather than failing earlier because the payload no longer matches its hash.
  for (const payload of [null, {}]) {
    for (const kind of ["modelExecution", "input_bound", "settlement"]) {
      const input = fixture({ model: true });
      if (kind === "modelExecution") {
        input.evidence.modelExecution = payload;
        input.assembly.modelDispatch.evidenceDigest = objectDigest(payload);
      } else {
        input.modelEvidence[kind] = payload;
        const field = kind === "input_bound" ? "bound" : "settlement";
        input.model.evidence[field].evidenceSha256 = objectDigest(payload);
      }
      await assert.rejects(prepareProductionReviews(input, clock));
    }
  }
});

test("optional migration record preserves fixed SQL hashes and the exact closed bootstrap input without executing SQL", async () => {
  const make = async () => {
    const input = fixture();
    input.migration = {
      schemaVersion: "unnc-reviewed-migrations-v1",
      approvalId: "synthetic-stage9-migrations",
      sourceRevision,
      resourceId: database,
      assemblyApprovalId: input.assembly.approvalId,
      baselineMigration: "0005",
      initialCatalog: [],
      initialSchemaHash: migrationSchemaHash([]),
      expiresAt: now + 60_000,
      migrations: reviewedMigrationSteps().map(({ id, sha256 }) => ({
        id,
        sha256,
      })),
      closedEpoch: {
        state: "closed",
        resourceId: database,
        revision: initialRevision,
        manifestHash,
        deploymentRevision: input.assembly.deploymentRevision,
      },
      firstInstall: {
        ...input.deployment.bootstrap,
        deploymentRevision: input.assembly.deploymentRevision,
      },
    };
    const api = await loadProductionPreparationApi();
    input.assembly.schemaHash = (
      await expectedMigratedProductionSchema(input.migration, {
        productionSchemaHash: api.productionSchemaHash,
      })
    ).schemaHash;
    return input;
  };
  const input = await make();
  const result = await prepareProductionReviews(input, clock);
  assert.deepEqual(
    recordJson(result, "migration/" + input.migration.approvalId + ".json"),
    input.migration,
  );
  const deployment = recordJson(result, `deployments/${sourceRevision}.json`);
  assert.equal(deployment.migrationApprovalId, input.migration.approvalId);
  assert.equal(Object.hasOwn(input.deployment, "migrationApprovalId"), false);
  const explicit = await make();
  explicit.deployment.migrationApprovalId = explicit.migration.approvalId;
  assert.deepEqual(await prepareProductionReviews(explicit, clock), result);
  const api = await loadProductionPreparationApi();
  assert.deepEqual(api.deploymentSchema.parse(deployment), deployment);
  const readers = api.createProductionReviewReaders({
    async get(key) {
      const record = result.records.find((record) => record.key === key);
      return record
        ? {
            size: record.size,
            arrayBuffer: async () => Uint8Array.from(record.bytes).buffer,
          }
        : null;
    },
  });
  assert.deepEqual(await readers.deployment(sourceRevision), deployment);
  assert.deepEqual(
    await readers.migration.read(deployment.migrationApprovalId),
    input.migration,
  );
  for (const change of [
    (f) => {
      delete f.migration.approvalId;
    },
    (f) => {
      f.migration.approvalId = 123;
    },
    (f) => {
      f.deployment.migrationApprovalId = "different-migration";
    },
    (f) => {
      f.deployment.migrationApprovalId = f.migration.approvalId;
      delete f.migration;
    },
    (f) => {
      f.migration.initialSchemaHash = "e".repeat(64);
    },
    (f) => {
      f.assembly.schemaHash = f.migration.initialSchemaHash;
    },
    (f) => {
      f.migration.migrations.reverse();
    },
    (f) => {
      f.migration.closedEpoch.revision = operationId;
    },
    (f) => {
      f.migration.firstInstall.approvalId = "different-action";
    },
  ]) {
    const invalid = await make();
    change(invalid);
    await assert.rejects(prepareProductionReviews(invalid, clock));
  }
});

test("private writer rejects a writable non-sticky parent or ancestor before creating output", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-review-parent-test-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const unsafe = path.join(temp, "unsafe");
  fs.mkdirSync(unsafe);
  fs.chmodSync(unsafe, 0o777);
  const privateChild = path.join(unsafe, "private");
  fs.mkdirSync(privateChild, { mode: 0o700 });
  const preparation = await prepareProductionReviews(fixture(), clock);
  for (const parent of [unsafe, privateChild]) {
    await assert.rejects(assertPreparationOutputParent(parent));
    const output = path.join(parent, "reviews");
    await assert.rejects(writeProductionReviews(preparation, output));
    assert.equal(fs.existsSync(output), false);
  }
  fs.chmodSync(unsafe, 0o1777);
  await assertPreparationOutputParent(privateChild);
});

test("private writer retains exact bytes, restricts directory permissions and refuses replacement", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-review-preparation-test-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const output = path.join(temp, "private");
  const preparation = await prepareProductionReviews(fixture(), clock);
  const summary = await writeProductionReviews(preparation, output);
  assert.equal(summary.sourceRevision, sourceRevision);
  assert.equal(summary.executionPerformed, false);
  assert.equal(summary.userApprovalVerified, false);
  assert.equal(summary.platformAuditVerified, false);
  assert.deepEqual(
    summary.records,
    preparation.records.map(({ key, size, sha256 }) => ({ key, size, sha256 })),
  );
  assert.equal(fs.statSync(output).mode & 0o777, 0o700);
  for (const record of preparation.records) {
    assert.deepEqual(
      fs.readFileSync(path.join(output, record.key)),
      record.bytes,
    );
    assert.equal(
      fs.statSync(path.join(output, record.key)).mode & 0o777,
      0o600,
    );
  }
  await assert.rejects(async () => writeProductionReviews(preparation, output));
});

test("private writer rechecks the captured clock and rejects expired preparation before creating output", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-review-expiry-test-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  let time = now;
  const preparation = await prepareProductionReviews(fixture(), {
    now: () => time,
  });
  time += 60_000;
  const output = path.join(temp, "expired");
  await assert.rejects(async () => writeProductionReviews(preparation, output));
  assert.equal(fs.existsSync(output), false);
});

test("private writer rejects symlink destinations and malformed record paths before escaping the directory", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-review-writer-test-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const target = path.join(temp, "target");
  fs.mkdirSync(target, { mode: 0o700 });
  const linked = path.join(temp, "linked");
  fs.symlinkSync(target, linked, "dir");
  const preparation = await prepareProductionReviews(fixture(), clock);
  await assert.rejects(async () => writeProductionReviews(preparation, linked));
  assert.deepEqual(fs.readdirSync(target), []);
  const malicious = await prepareProductionReviews(fixture(), clock);
  malicious.records[0].key = "../escaped.json";
  await assert.rejects(async () =>
    writeProductionReviews(malicious, path.join(temp, "invalid")),
  );
  assert.equal(fs.existsSync(path.join(temp, "escaped.json")), false);
  const altered = await prepareProductionReviews(fixture(), clock);
  altered.records[0].bytes[0] ^= 1;
  altered.records[0].sha256 = digest(altered.records[0].bytes);
  const changed = path.join(temp, "changed");
  await assert.rejects(async () => writeProductionReviews(altered, changed));
  assert.equal(fs.existsSync(changed), false);

  const racing = await prepareProductionReviews(fixture(), clock);
  const expected = racing.records.map(({ key, bytes }) => ({
    key,
    bytes: Buffer.from(bytes),
  }));
  const copiedOutput = path.join(temp, "captured");
  const pending = writeProductionReviews(racing, copiedOutput);
  racing.sourceRevision = "e".repeat(40);
  racing.records[0].bytes[0] ^= 1;
  racing.records[0].sha256 = digest(racing.records[0].bytes);
  const summary = await pending;
  assert.equal(summary.sourceRevision, sourceRevision);
  assert.deepEqual(
    summary.records,
    expected.map(({ key, bytes }) => ({
      key,
      size: bytes.length,
      sha256: digest(bytes),
    })),
  );
  for (const { key, bytes } of expected) {
    assert.deepEqual(fs.readFileSync(path.join(copiedOutput, key)), bytes);
  }
});
