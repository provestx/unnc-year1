import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { runLargeUploadObservation } from "../scripts/run-large-upload-observation.mjs";
import { accountId } from "../scripts/release-backup.mjs";
test("manual observation appends audit under a new lease without authorizing retry", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
    );
    const sha = "a".repeat(40),
      id = "11111111-1111-4111-8111-111111111111",
      images = Object.fromEntries(
        ["pdf", "office", "image"].map((k) => [
          k,
          `registry.cloudflare.com/${accountId}/unnc-${k}@sha256:${"b".repeat(64)}`,
        ]),
      );
    db.prepare(
      "INSERT INTO task_sync_state VALUES('release:large-container-provision:v1',?)",
    ).run(
      JSON.stringify({
        phase: "upload-starting",
        sourceSha: sha,
        runId: "122",
        activeVersionId: id,
        images,
      }),
    );
    db.prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)").run(
      '{"enabled":true}',
    );
    const query = async (sql, params = []) => ({
      results: /^\s*SELECT/i.test(sql)
        ? db.prepare(sql).all(...params)
        : (db.prepare(sql).run(...params), []),
    });
    const lock = async (action, owner) => {
      if (action === "acquire") {
        db.prepare("INSERT INTO study_writer_lease VALUES('study',?,?)").run(
          owner,
          Date.now() + 60000,
        );
        return { held: true };
      }
      if (action === "release")
        db.prepare("DELETE FROM study_writer_lease WHERE owner=?").run(owner);
      return { held: true };
    };
    const env = {
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: sha,
      EXPECTED_RELEASE_SHA: sha,
      GITHUB_RUN_ID: "123",
      GITHUB_RUN_ATTEMPT: "1",
      FAILED_PROVISION_RUN_ID: "122",
      EXPECTED_ACTIVE_VERSION: id,
      GH_TOKEN: "synthetic",
    };
    const state = {
      active: { id, version: { resources: { bindings: [] } } },
      latestVersionId: id,
      migrationTag: "v1",
    };
    const result = await runLargeUploadObservation({
      env,
      query,
      lock,
      isAncestor: () => true,
      verifyMainSource: async () => {},
      readState: async () => state,
      verifyImages: async () => true,
      verifyContainers: async () => true,
    });
    assert.deepEqual(result, {
      phase: "upload-starting",
      outcome: "upload-result-unknown",
      retryAllowed: false,
    });
    const saved = JSON.parse(
      db
        .prepare(
          "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
        )
        .get().payload,
    );
    assert.equal(saved.phase, "upload-starting");
    assert.equal(saved.uploadObservations.length, 1);
  } finally {
    db.close();
  }
});
