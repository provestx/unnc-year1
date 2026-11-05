import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { durableLargeCheckpoint } from "../scripts/run-large-provision-release.mjs";
import { accountId } from "../scripts/release-backup.mjs";
const oldSha = "ec11424af44cd02cdb99e3dfb4fefccb82c4ab2f",
  sha = "a".repeat(40),
  id = "11111111-1111-4111-8111-111111111111";
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  const images = Object.fromEntries(
    ["pdf", "office", "image"].map((kind) => [
      kind,
      `registry.cloudflare.com/${accountId}/unnc-${kind}@sha256:${"b".repeat(64)}`,
    ]),
  );
  const previous = {
    phase: "upload-starting",
    sourceSha: oldSha,
    runId: "122",
    owner: "old",
    activeVersionId: id,
    images,
  };
  db.prepare(
    "INSERT INTO task_sync_state VALUES('release:large-container-provision:v1',?)",
  ).run(JSON.stringify(previous));
  db.prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)").run(
    '{"enabled":true}',
  );
  db.prepare("INSERT INTO study_writer_lease VALUES('study','new',?)").run(
    Date.now() + 60000,
  );
  const query = async (sql, params = []) => ({
    results: /^\s*SELECT/i.test(sql)
      ? db.prepare(sql).all(...params)
      : (db.prepare(sql).run(...params), []),
  });
  const checkpoint = durableLargeCheckpoint({
    query,
    owner: "new",
    sha,
    runId: "123",
  });
  const state = {
    active: { id, version: { resources: { bindings: [] } } },
    latestVersionId: id,
    migrationTag: "v1",
  };
  const args = {
    expectedRunId: "122",
    expectedActiveVersion: id,
    readState: async () => state,
    verifyLegacy: async () => true,
    verifyImages: async () => true,
    verifyContainers: async () => true,
    verifyBackup: async () => {},
    verifySource: async () => {},
    assertMaintenance: async () => {},
  };
  return { db, checkpoint, args, previous, state };
}
test("recovery retains the entire unknown upload and adopts only verified images", async () => {
  const f = fixture();
  try {
    await f.checkpoint.recoverUnknown(f.args);
    const saved = f.checkpoint.state();
    assert.equal(saved.phase, "images-staged");
    assert.equal(saved.sourceSha, sha);
    assert.equal(saved.recoveredUnknownUpload.outcome, "unknown");
    assert.deepEqual(saved.recoveredUnknownUpload.checkpoint, f.previous);
  } finally {
    f.db.close();
  }
});
test("wrong version, changed resources, missing backup, old source mismatch or missing lease never alters the checkpoint", async () => {
  for (const failure of [
    "version",
    "race",
    "backup",
    "source",
    "lease",
    "maintenance",
    "auth",
  ]) {
    const f = fixture();
    try {
      if (failure === "version")
        f.args.readState = async () => ({
          ...f.state,
          latestVersionId: "22222222-2222-4222-8222-222222222222",
        });
      if (failure === "race") {
        let count = 0;
        f.args.readState = async () =>
          ++count === 1 ? f.state : { ...f.state, migrationTag: "changed" };
      }
      if (failure === "backup")
        f.args.verifyBackup = async () => {
          throw Error("missing");
        };
      if (failure === "source") f.args.verifyLegacy = async () => false;
      if (failure === "auth")
        f.args.verifyImages = async () => {
          throw Error("authentication unavailable");
        };
      if (failure === "lease")
        f.db.prepare("DELETE FROM study_writer_lease").run();
      if (failure === "maintenance")
        f.db
          .prepare(
            "UPDATE task_sync_state SET payload=? WHERE id='site:maintenance'",
          )
          .run('{"enabled":false}');
      await assert.rejects(f.checkpoint.recoverUnknown(f.args));
      const saved = JSON.parse(
        f.db
          .prepare(
            "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
          )
          .get().payload,
      );
      assert.deepEqual(saved, f.previous, failure);
    } finally {
      f.db.close();
    }
  }
});

test("a fresh lease can resume before dispatch while preserving prior attempts, but not after dispatch starts", async () => {
  const f = fixture();
  try {
    await f.checkpoint.recoverUnknown(f.args);
    f.db
      .prepare("UPDATE study_writer_lease SET owner='next' WHERE id='study'")
      .run();
    const query = async (sql, params = []) => ({
      results: /^\s*SELECT/i.test(sql)
        ? f.db.prepare(sql).all(...params)
        : (f.db.prepare(sql).run(...params), []),
    });
    const next = durableLargeCheckpoint({
      query,
      owner: "next",
      sha,
      runId: "124",
    });
    await next.recoverUnknown(f.args);
    assert.deepEqual(
      next.state().recoveredUnknownUpload.checkpoint,
      f.previous,
    );
    assert.equal(next.state().recoveryAttempts[0].runId, "123");
    await next.update({ phase: "official-migration-starting" });
    f.db
      .prepare("UPDATE study_writer_lease SET owner='third' WHERE id='study'")
      .run();
    const third = durableLargeCheckpoint({
      query,
      owner: "third",
      sha,
      runId: "125",
    });
    await assert.rejects(third.recoverUnknown(f.args));
  } finally {
    f.db.close();
  }
});

test("recovery reports the failing image-auth stage without exposing provider text", async () => {
  const f = fixture();
  try {
    f.args.verifyImages = async () => {
      throw Error("Temporary registry authentication rejected");
    };
    await assert.rejects(
      f.checkpoint.recoverUnknown(f.args),
      (error) =>
        error.phase === "image-verification" &&
        error.code === "REGISTRY_AUTH_REJECTED",
    );
    const saved = JSON.parse(
      f.db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
        )
        .get().payload,
    );
    assert.deepEqual(saved, f.previous);
  } finally {
    f.db.close();
  }
});
