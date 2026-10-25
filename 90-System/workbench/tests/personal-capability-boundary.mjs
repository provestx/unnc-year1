// Trusted server primitive only; all resources and approval records are disposable.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMinimalRelease,
  minimalReleaseFixture,
} from "./fixtures/minimal-personal-release.mjs";
import { reviewedPersonalTransform } from "../scripts/personal-materials-transform.mjs";
import { migrationDigest } from "../scripts/production-migration-ledger.mjs";
const built = await buildMinimalRelease({ after });
function statements(f, root, tail = false) {
  const approvalHash = migrationDigest(root),
    operationHash = migrationDigest({
      approvalHash,
      migration: "0013",
      predecessor: root.predecessor.terminalDigest,
    });
  const receipt = {
    migrationId: "0013",
    sqlHash: reviewedPersonalTransform().sha256,
    approvalHash,
    operationHash,
    beforeSchemaHash: root.beforeCatalogHash,
    afterSchemaHash: root.afterCatalogHash,
    closedRevision: root.closedEpoch.revision,
    predecessorDigest: root.predecessor.terminalDigest,
    beforeDataHash: root.beforeDataHash,
    protectionHash: migrationDigest(root.protection),
    runId: root.lease.runId,
    closeOperationId: root.closeOperationId,
  };
  const input = reviewedPersonalTransform().statements.map((sql) =>
    f.db.prepare(sql),
  );
  input.push(
    f.db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind(
        "0013",
        receipt.sqlHash,
        approvalHash,
        operationHash,
        root.beforeCatalogHash,
        root.afterCatalogHash,
        root.closedEpoch.revision,
        JSON.stringify(receipt),
      ),
  );
  if (tail) input.push(f.db.prepare("SELECT json('synthetic-tail-failure')"));
  return input;
}
test(
  "trusted exact migration primitive independently fences live lease and close operation, rejects drift and keeps failure atomic",
  { timeout: 120000 },
  async (t) => {
    const f = await minimalReleaseFixture(t, built);
    const closed = await f.close();
    const root = structuredClone(f.roots.get(f.options.approvalId));
    root.closedEpoch = structuredClone(f.epoch);
    root.closeOperationId = closed.operationId;
    f.roots.set(root.approvalId, root);
    const port = f.personalMigrationPort();
    const raw = await f.mf.getD1Database("SOURCE_DB");
    const unchanged = async () => {
      assert.equal(
        await raw
          .prepare("SELECT count(*) n FROM workbench_migration_journal")
          .first("n"),
        7,
      );
      assert.equal(
        await raw
          .prepare(
            "SELECT count(*) n FROM sqlite_schema WHERE name='material_personal_schema'",
          )
          .first("n"),
        0,
      );
    };
    await raw
      .prepare("UPDATE study_writer_lease SET owner='synthetic:other'")
      .run();
    await assert.rejects(port.batch(statements(f, root)));
    await unchanged();
    await raw
      .prepare("UPDATE study_writer_lease SET owner=? WHERE id='study'")
      .bind(root.lease.owner)
      .run();
    root.closeOperationId = crypto.randomUUID();
    await assert.rejects(port.batch(statements(f, root)));
    await unchanged();
    root.closeOperationId = closed.operationId;
    root.migration.sha256 = "0".repeat(64);
    await assert.rejects(port.batch(statements(f, root)));
    await unchanged();
    root.migration.sha256 = reviewedPersonalTransform().sha256;
    await assert.rejects(
      port.batch([
        f.db.prepare("DELETE FROM material_versions"),
        ...statements(f, root),
      ]),
    );
    await unchanged();
    await assert.rejects(port.batch(statements(f, root, true)));
    await unchanged();
  },
);
