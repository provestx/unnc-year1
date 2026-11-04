import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { sqliteD1, principal } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-restore-fence-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
const entry = path.join(temp, "entry.mjs");
fs.writeFileSync(
  entry,
  [
    "cloud/access/release-maintenance.ts",
    "cloud/intake/large-upload-state.ts",
    "cloud/intake/large-upload-storage.ts",
    "cloud/intake/large-upload-restore-fence.ts",
  ]
    .map((name) => `export * from ${JSON.stringify(path.join(app, name))};`)
    .join("\n"),
);
await build({
  entryPoints: [entry],
  outfile: path.join(temp, "bundle.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "bundle.mjs")));
async function fixture(t) {
  const db = sqliteD1(),
    who = principal(),
    sql = db.db;
  t.after(() => sql.close());
  sql.exec(
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER)",
  );
  sql.exec(
    fs
      .readFileSync(
        path.join(app, "cloud/migrations/0011-release-maintenance.sql"),
        "utf8",
      )
      .split("CREATE UNIQUE INDEX owner_rollback_revoke_once")[0],
  );
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
      "utf8",
    ),
  );
  sql.prepare("INSERT INTO auth_users VALUES(?)").run(who.accountId);
  sql
    .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
    .run("restore-lease", Date.now() + 600_000);
  const input = {
    ownerId: who.accountId,
    operationId: randomUUID(),
    requestHash: "a".repeat(64),
    originalSha256: "b".repeat(64),
    filename: "synthetic.pdf",
    byteLength: 3,
    courseId: randomUUID(),
    generateExercises: false,
    reviewBeforeArchive: true,
    createdAt: new Date().toISOString(),
  };
  const state = api.recordMultipartStarted(
    api.createLargeUploadState(input),
    "synthetic-old-upload",
  );
  sql
    .prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)")
    .run(
      state.ownerId,
      state.operationId,
      state.requestHash,
      state.revision,
      state.state,
      JSON.stringify(state),
    );
  const nativeBatch = db.batch.bind(db);
  let beforeNextBatch = null;
  db.batch = async (statements) => {
    const hook = beforeNextBatch;
    beforeNextBatch = null;
    if (hook) hook();
    return nativeBatch(statements);
  };
  api.bindReleaseMaintenance(db, {
    mode: "isolated-development",
    syntheticAccountIds: [who.accountId],
    deploymentRevision: "synthetic-release",
  });
  const controller = api.createReleaseMaintenanceController(db),
    authority = controller.authorize(),
    revision = randomUUID(),
    manifestHash = "c".repeat(64);
  await controller.initialize(authority, {
    operationId: randomUUID(),
    revision,
    state: "closed",
    manifestHash,
  });
  const epoch = {
    revision,
    manifestHash,
    deploymentRevision: "synthetic-release",
  };
  const create = () =>
    api.createLargeUploadRestoreDbFence({
      db,
      authority,
      epoch,
      leaseOwner: "restore-lease",
      async authorizationChecks(owner) {
        return [{ sql: "SELECT ?=?", bindings: [owner, who.accountId] }];
      },
    });
  return {
    db,
    sql,
    who,
    state,
    create,
    sabotage(fn) {
      beforeNextBatch = fn;
    },
  };
}
test("restore D1 fence atomically guards state transitions with closed epoch and live lease", async (t) => {
  const f = await fixture(t),
    fence = await f.create();
  const next = await fence.repository.quarantineRestored(f.state);
  assert.equal(next.state, "unknown");
  assert.notEqual(next.revision, f.state.revision);
  assert.equal(
    (await fence.repository.read(f.who.accountId, f.state.operationId))
      .revision,
    next.revision,
  );
  await assert.rejects(
    f.db
      .prepare("UPDATE material_large_upload_operations SET state='failed'")
      .run(),
  );
});
test("restored incomplete upload requires a new attempt and refuses ambiguous completion", async (t) => {
  const f = await fixture(t),
    fence = await f.create();
  const quarantined = await fence.quarantineForClientRestart(f.state);
  assert.equal(quarantined.state, "unknown");
  assert.equal(quarantined.restartRequired, true);
  assert.equal(quarantined.originalSha256, f.state.originalSha256);
  const restarted = await fence.repository.restart(quarantined);
  assert.equal(restarted.state, "starting");
  assert.notEqual(restarted.attemptId, f.state.attemptId);
  assert.equal(restarted.uploadId, null);
  assert.equal(restarted.parts.length, 0);
  await assert.rejects(fence.quarantineForClientRestart(f.state), {
    code: "REVISION_CONFLICT",
  });
  const allParts = api.recordLargeUploadPart(
    api.claimLargeUploadPart(f.state, {
      partNumber: 1,
      sha256: "b".repeat(64),
      byteLength: 3,
    }),
    { partNumber: 1, sha256: "b".repeat(64), byteLength: 3, etag: "synthetic" },
  );
  const completing = api.claimLargeUploadCompletion(allParts);
  assert.equal(api.canRestartRestoredLargeUpload(completing), false);
  assert.equal(
    api.canRestartRestoredLargeUpload(api.markLargeUploadUnknown(completing)),
    false,
  );
});
test("restore scans all rows and blocks ambiguous completion before quarantining any", async (t) => {
  const f = await fixture(t),
    fence = await f.create();
  const other = api.createLargeUploadState({
    ...f.state,
    operationId: randomUUID(),
  });
  const started = api.recordMultipartStarted(other, "other-upload");
  const part = api.recordLargeUploadPart(
    api.claimLargeUploadPart(started, {
      partNumber: 1,
      sha256: "b".repeat(64),
      byteLength: 3,
    }),
    { partNumber: 1, sha256: "b".repeat(64), byteLength: 3, etag: "synthetic" },
  );
  const ambiguous = api.claimLargeUploadCompletion(part);
  f.sql
    .prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)")
    .run(
      ambiguous.ownerId,
      ambiguous.operationId,
      ambiguous.requestHash,
      ambiguous.revision,
      ambiguous.state,
      JSON.stringify(ambiguous),
    );
  await assert.rejects(fence.quarantineAllForClientRestart());
  assert.equal(
    (await fence.repository.read(f.state.ownerId, f.state.operationId))
      .revision,
    f.state.revision,
  );
  f.sql
    .prepare(
      "DELETE FROM material_large_upload_operations WHERE operation_id=?",
    )
    .run(ambiguous.operationId);
  assert.deepEqual(await fence.quarantineAllForClientRestart(), {
    restartRequired: 1,
    grantsProductionAdmission: false,
  });
  assert.equal(
    (await fence.repository.read(f.state.ownerId, f.state.operationId))
      .restartRequired,
    true,
  );
});
test("restore verifier rejects a forged exclusive session", async (t) => {
  const f = await fixture(t),
    fence = await f.create();
  await assert.rejects(
    fence.verifyOriginalsInExclusiveScope(
      {
        async check() {},
        async run(work) {
          return work();
        },
      },
      {
        databaseResourceId: "fake-db",
        originals: { resourceId: "fake-bucket", namespace: null, bucket: {} },
      },
    ),
    { code: "GATE_REVOKED" },
  );
  assert.equal(
    (await fence.repository.read(f.state.ownerId, f.state.operationId))
      .revision,
    f.state.revision,
  );
});
test("interrupted quarantine resumes without rewriting already quarantined rows", async (t) => {
  const f = await fixture(t),
    fence = await f.create();
  const other = api.createLargeUploadState({
    ...f.state,
    operationId: randomUUID(),
  });
  f.sql
    .prepare("INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)")
    .run(
      other.ownerId,
      other.operationId,
      other.requestHash,
      other.revision,
      other.state,
      JSON.stringify(other),
    );
  f.sabotage(() =>
    f.sabotage(() => {
      throw Error("synthetic interruption before next batch");
    }),
  );
  await assert.rejects(
    fence.quarantineAllForClientRestart(),
    /synthetic interruption/,
  );
  const states = await Promise.all(
    [f.state, other].map((state) =>
      fence.repository.read(state.ownerId, state.operationId),
    ),
  );
  const first = states.find((state) => state.restartRequired);
  assert.ok(first);
  assert.equal(states.filter((state) => state.restartRequired).length, 1);
  assert.deepEqual(await fence.quarantineAllForClientRestart(), {
    restartRequired: 2,
    grantsProductionAdmission: false,
  });
  const after = await fence.repository.read(first.ownerId, first.operationId);
  assert.deepEqual(after, first);
  assert.deepEqual(await fence.quarantineAllForClientRestart(), {
    restartRequired: 2,
    grantsProductionAdmission: false,
  });
  assert.deepEqual(
    await fence.repository.read(first.ownerId, first.operationId),
    first,
  );
});
test("expired lease between precheck and transaction rolls back the D1 write", async (t) => {
  const f = await fixture(t),
    fence = await f.create();
  f.sabotage(() =>
    f.sql
      .prepare("UPDATE study_writer_lease SET expires_at=0 WHERE id='study'")
      .run(),
  );
  await assert.rejects(fence.repository.quarantineRestored(f.state));
  assert.equal(
    (await fence.repository.read(f.who.accountId, f.state.operationId))
      .revision,
    f.state.revision,
  );
  await assert.rejects(fence.assertRestoreFence());
});
test("restore fence refuses forged authority and an expired lease", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    api.createLargeUploadRestoreDbFence({
      db: f.db,
      authority: {},
      epoch: {
        revision: randomUUID(),
        manifestHash: "c".repeat(64),
        deploymentRevision: "synthetic-release",
      },
      leaseOwner: "restore-lease",
      async authorizationChecks() {
        return [{ sql: "SELECT 1", bindings: [] }];
      },
    }),
  );
  f.sql
    .prepare("UPDATE study_writer_lease SET expires_at=0 WHERE id='study'")
    .run();
  await assert.rejects(f.create());
});
