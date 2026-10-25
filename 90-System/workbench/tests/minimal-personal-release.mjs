// Real local D1/R2/SQLite DO and JSON framing. Deploy/public probes are callbacks;
// neither Cloudflare REST atomicity nor a production release is claimed here.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMinimalRelease,
  minimalReleaseFixture,
  hash,
} from "./fixtures/minimal-personal-release.mjs";
import {
  createReviewedD1JsonRequest,
  createReviewedMigrationDatabase,
} from "../scripts/migrate-cloud.mjs";
import { reviewedPersonalTransform } from "../scripts/personal-materials-transform.mjs";
import { runReviewedPersonalRelease } from "../scripts/personal-release-orchestration.mjs";
import {
  migrationDataSnapshot,
  migrationDigest,
} from "../scripts/production-migration-ledger.mjs";

const built = await buildMinimalRelease({ after });
const sourceResourceId = "c8f74c6b-2225-4904-bb61-95cefe8f5e21";
const target = {
  resourceId: sourceResourceId,
  configuration: {
    account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
    d1_databases: [
      {
        binding: "DB",
        database_name: "unncstudy-restore-verification-20261013",
        database_id: sourceResourceId,
      },
    ],
  },
};
const reply = (result) => ({
  ok: true,
  json: async () => ({ success: true, result }),
});
async function releaseFixture(
  t,
  {
    migrationMode = "success",
    deployMode = "success",
    originalEnabled = false,
  } = {},
) {
  const calls = [],
    deliveries = { mutation: 0, posts: 0, statements: 0 },
    artifact = new TextEncoder().encode(
      "SYNTHETIC_TESTED_IMMUTABLE_DEPLOYMENT_ARTIFACT",
    );
  const f = await minimalReleaseFixture(t, built, {
    onGuardEvent: ({ method }) =>
      process.stderr.write(`# local guard ${method} confirmed\n`),
    databaseWrapper: async (native) => {
      const request = createReviewedD1JsonRequest({
        target,
        send: async (url, init) => {
          if (init.method === "GET")
            return reply({
              uuid: sourceResourceId,
              name: target.configuration.d1_databases[0].database_name,
            });
          deliveries.posts++;
          const { batch } = JSON.parse(init.body),
            mutation = batch.some(
              (s) => s.sql === "PRAGMA defer_foreign_keys=ON",
            );
          if (mutation) {
            deliveries.mutation++;
            deliveries.statements = batch.length;
            process.stderr.write(
              `# local 0013 JSON batch: ${batch.length} statements, delivery ${deliveries.mutation}\n`,
            );
            for (const sql of reviewedPersonalTransform().statements)
              assert.equal(batch.filter((s) => s.sql === sql).length, 1);
          }
          const prepared = batch.map(({ sql, params }) =>
            native.prepare(sql).bind(...params),
          );
          if (mutation && migrationMode === "tail-failure")
            prepared.push(
              native.prepare("SELECT json('synthetic-tail-failure')"),
            );
          const results = await native.batch(prepared);
          if (mutation && migrationMode === "lost-response")
            throw Error("synthetic committed response loss");
          return reply(results);
        },
      });
      return createReviewedMigrationDatabase({ target, request });
    },
  });
  const binding = {
    sourceRevision: f.options.sourceRevision,
    sourceTree: "d".repeat(40),
    artifactSha256: hash(artifact),
    runId: f.lease.runId,
    resourceIds: {
      database: sourceResourceId,
      restoreDatabase: f.aggregateOptions.target.database.resourceId,
    },
  };
  let enabled = originalEnabled,
    originalPayload = JSON.stringify({ enabled: originalEnabled }),
    freeze,
    beforeMigration,
    observedProof;
  const record = (stage) => {
    calls.push(stage);
    process.stderr.write(`# local release ${stage}\n`);
  };
  const provider = {
    backupOperationId: f.input.operationId,
    backup: f.aggregate,
    async verifyCandidate(actual) {
      record("candidate");
      assert.equal(actual.sourceRevision, binding.sourceRevision);
      assert.equal(actual.artifactSha256, hash(artifact));
      return {
        sourceRevision: binding.sourceRevision,
        sourceTree: binding.sourceTree,
        artifactSha256: binding.artifactSha256,
      };
    },
    async readMaintenance() {
      record("read-maintenance");
      return { enabled, payload: originalPayload };
    },
    async freeze() {
      record("freeze");
      enabled = true;
      const closed = await f.close();
      await assert.rejects(
        f.db
          .prepare(
            "INSERT INTO task_sync_state(id,payload) VALUES('synthetic-forbidden-writer','{}')",
          )
          .run(),
        (error) => error.code === "MAINTENANCE_CLOSED",
      );
      const epoch = Object.fromEntries(
        ["state", "revision", "manifestHash", "deploymentRevision"].map(
          (key) => [key, f.epoch[key]],
        ),
      );
      await assert.rejects(
        f.service.admitWriter({
          writerId: "synthetic-installed-writer",
          requestId: crypto.randomUUID(),
          resources: f.resources,
          epoch,
        }),
        (error) => error.code === "OPEN_OR_CHANGED_EPOCH",
      );
      freeze = {
        lease: f.lease,
        closedEpoch: structuredClone(f.epoch),
        closeOperationId: closed.operationId,
      };
      return freeze;
    },
    async assertFrozen(actual) {
      assert.equal(actual, freeze);
      const row = await f.nativeDb
        .prepare(
          "SELECT state,revision,operation_id FROM release_maintenance WHERE singleton=1",
        )
        .first();
      assert.equal(row.state, "closed");
      assert.equal(row.revision, freeze.closedEpoch.revision);
      assert.equal(row.operation_id, freeze.closeOperationId);
      const lease = await f.nativeDb
        .prepare(
          "SELECT owner,expires_at FROM study_writer_lease WHERE id='study'",
        )
        .first();
      assert.equal(lease.owner, f.lease.owner);
      assert.equal(lease.expires_at, f.lease.expiresAt);
    },
    async prepareMigration({ proof, summary }) {
      record("prepare");
      observedProof = proof;
      assert.deepEqual(
        summary,
        f.api.productionBackupAggregateProofSummary(proof),
      );
      await f.attachProof(proof);
      const invalidScope = structuredClone(f.roots.get(f.options.approvalId));
      invalidScope.protection.artifactSha256 = "0".repeat(64);
      assert.equal(
        await f.options.verification.protection(invalidScope),
        false,
      );
      assert.equal(f.verificationCalls, 0);
      beforeMigration = migrationDigest(
        await migrationDataSnapshot(f.nativeDb),
      );
      return f.runner();
    },
    async deploy({ binding: actual, receipt }) {
      record("deploy");
      assert.equal(receipt.migrationId, "0013");
      assert.equal(actual.artifactSha256, hash(artifact));
      if (deployMode === "unknown")
        throw Error("synthetic deploy outcome unknown");
      return {
        sourceRevision: actual.sourceRevision,
        artifactSha256: hash(artifact),
      };
    },
    async verifyPublished({ binding: actual }) {
      record("published");
      return {
        sourceRevision: actual.sourceRevision,
        artifactSha256: hash(artifact),
        readOnly: true,
      };
    },
    async restoreMaintenance({ original }) {
      record("restore");
      if (!original.enabled) await f.reopen();
      enabled = original.enabled;
      assert.equal(original.payload, originalPayload);
      return { enabled };
    },
    async retainFailure() {
      record("retain-failure");
      const row = await f.nativeDb
        .prepare("SELECT state FROM release_maintenance WHERE singleton=1")
        .first();
      return { closed: row.state === "closed" && enabled };
    },
  };
  return {
    ...f,
    binding,
    provider,
    calls,
    deliveries,
    run: () => runReviewedPersonalRelease({ ...binding, provider }),
    get summary() {
      return f.summary;
    },
    get seals() {
      return f.seals;
    },
    get verificationCalls() {
      return f.verificationCalls;
    },
    get enabled() {
      return enabled;
    },
    get beforeMigration() {
      return beforeMigration;
    },
    get observedProof() {
      return observedProof;
    },
  };
}

test(
  "formal local entry: one protected snapshot, real independent readback, exact 0013 JSON commit ACK recovery, artifact deploy then reopen",
  { timeout: 900000 },
  async (t) => {
    const f = await releaseFixture(t, { migrationMode: "lost-response" });
    const result = await f.run();
    assert.ok(result);
    assert.equal(f.deliveries.mutation, 1);
    assert.equal(f.deliveries.statements, 197);
    assert.equal(f.seals, 2);
    assert.equal(
      f.verificationCalls,
      1,
      "all precommit gates verify the same genuine opaque proof once",
    );
    assert.equal(f.summary.core.actualIndependentReadback, true);
    assert.equal(f.summary.core.protectedArtifactPersisted, true);
    assert.equal(f.summary.application.complete, true);
    assert.equal(f.summary.application.schemaProfile, "daily-0012-v1");
    assert.equal(f.summary.grantsProductionAdmission, false);
    assert.equal(
      f.summary.core.sourceResourceIds.includes(sourceResourceId),
      true,
    );
    assert.equal(
      f.summary.core.targetResourceIds.includes(
        f.binding.resourceIds.restoreDatabase,
      ),
      true,
    );
    assert.throws(() =>
      f.api.productionBackupAggregateProofSummary(
        structuredClone(f.observedProof),
      ),
    );
    assert.equal(
      (
        await f.nativeDb
          .prepare(
            "SELECT count(*) n FROM workbench_migration_journal WHERE migration_id='0013'",
          )
          .first()
      ).n,
      1,
    );
    assert.equal(
      (
        await f.targetDb
          .prepare(
            "SELECT count(*) n FROM sqlite_schema WHERE name='material_personal_schema'",
          )
          .first()
      ).n,
      0,
      "the protected target remains the immutable pre-0013 image",
    );
    assert.deepEqual(
      new Uint8Array(
        await (await f.targetBucket.get("assets/" + f.assetKey)).arrayBuffer(),
      ),
      f.content,
    );
    assert.deepEqual(f.calls, [
      "candidate",
      "read-maintenance",
      "freeze",
      "prepare",
      "candidate",
      "deploy",
      "published",
      "restore",
      "read-maintenance",
    ]);
    assert.equal(f.enabled, false);
    assert.equal(
      (
        await f.nativeDb
          .prepare("SELECT state FROM release_maintenance WHERE singleton=1")
          .first()
      ).state,
      "open",
    );
    await f.db
      .prepare(
        "INSERT INTO task_sync_state(id,payload) VALUES('synthetic-reopened-writer','{}')",
      )
      .run();
    const epoch = Object.fromEntries(
      ["state", "revision", "manifestHash", "deploymentRevision"].map((key) => [
        key,
        f.epoch[key],
      ]),
    );
    const ticket = await f.service.admitWriter({
      writerId: "synthetic-installed-writer",
      requestId: crypto.randomUUID(),
      resources: f.resources,
      epoch,
    });
    await f.service.finishWriter(ticket);
    await assert.rejects(
      f.options.verification.protection(f.roots.get(f.options.approvalId), {
        complete: true,
      }),
    );
    assert.equal(
      f.verificationCalls,
      1,
      "the real open epoch rejects before any cached proof can authorize a migration",
    );
    const records = await f.rpc("inspectRecords"),
      mutations = records.filter((r) => r.key.startsWith("mutation:"));
    assert.ok(mutations.length >= 10);
    assert.equal(
      mutations.every((r) => r.value.state === "terminal"),
      true,
    );
    assert.equal(
      records
        .filter((r) => r.key.startsWith("lease:"))
        .every((r) => r.value.state === "released"),
      true,
    );
  },
);

test(
  "formal local entry: tail failure rolls back 0013, retains the only protected image and stays closed",
  { timeout: 900000 },
  async (t) => {
    const f = await releaseFixture(t, { migrationMode: "tail-failure" });
    await assert.rejects(f.run());
    assert.equal(f.deliveries.mutation, 1);
    assert.equal(f.deliveries.statements, 197);
    assert.equal(f.seals, 2);
    assert.equal(f.verificationCalls, 1);
    assert.equal(
      migrationDigest(await migrationDataSnapshot(f.nativeDb)),
      f.beforeMigration,
    );
    assert.equal(
      (
        await f.nativeDb
          .prepare(
            "SELECT count(*) n FROM workbench_migration_journal WHERE migration_id='0013'",
          )
          .first()
      ).n,
      0,
    );
    assert.equal(f.enabled, true);
    assert.equal(
      (
        await f.nativeDb
          .prepare("SELECT state FROM release_maintenance WHERE singleton=1")
          .first()
      ).state,
      "closed",
    );
    assert.equal(f.calls.includes("deploy"), false);
    assert.equal(f.calls.includes("restore"), false);
    assert.equal(f.calls.at(-1), "retain-failure");
    assert.ok(await f.sourceBucket.get("main-backups/fixed.backup"));
  },
);

test(
  "formal local entry: dirty independent target is refused before sealing, migration, deployment or reopen",
  { timeout: 120000 },
  async (t) => {
    const f = await releaseFixture(t);
    await f.targetDb
      .prepare("CREATE TABLE synthetic_contamination(id TEXT)")
      .run();
    await assert.rejects(f.run());
    assert.equal(f.deliveries.mutation, 0);
    assert.equal(f.seals, 0);
    assert.equal(f.enabled, true);
    assert.equal(f.calls.includes("prepare"), false);
    assert.equal(f.calls.includes("deploy"), false);
    assert.equal(f.calls.includes("restore"), false);
    assert.equal(f.calls.at(-1), "retain-failure");
  },
);
