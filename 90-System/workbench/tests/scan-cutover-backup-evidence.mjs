import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { databaseId } from "../scripts/release-backup.mjs";
import { verifyScanBackupArtifact } from "../scripts/verify-scan-backup-artifact.mjs";
import { recordScanCutoverEvidence } from "../scripts/record-scan-cutover-evidence.mjs";
const sha = "a".repeat(40),
  candidateId = "11111111-1111-4111-8111-111111111111",
  activeId = "22222222-2222-4222-8222-222222222222";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
test("publisher verifies same-run downloaded artifact bytes and binds evidence under its lease", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cutover-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, "backup"),
    download = path.join(root, "download");
  fs.mkdirSync(directory);
  fs.mkdirSync(download);
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    EXPECTED_RELEASE_SHA: sha,
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "1",
    UNNC_LEASE_OWNER: "release:123",
    RELEASE_BACKUP_ARTIFACT_ID: "456",
    RELEASE_VERIFIED_BACKUP_DIR: download,
  };
  fs.writeFileSync(
    path.join(directory, "database.sql"),
    "synthetic backup only",
  );
  fs.writeFileSync(
    path.join(directory, "recovery.json"),
    JSON.stringify({
      databaseId,
      sha,
      capturedAt: new Date().toISOString(),
      recovery: { bookmark: "synthetic" },
    }),
  );
  for (const name of ["database.sql", "recovery.json"])
    fs.copyFileSync(path.join(directory, name), path.join(download, name));
  const backupSha256 = digest(
    fs.readFileSync(path.join(directory, "database.sql")),
  );
  assert.equal(
    await verifyScanBackupArtifact({
      artifactId: "456",
      runId: "123",
      sourceSha: sha,
      backupSha256,
      directory,
      env,
    }),
    true,
  );
  let stored = null,
    writes = 0;
  const query = async (sql, params) => {
    if (sql.startsWith("INSERT")) {
      writes++;
      stored ??= params[1];
      return { results: [] };
    }
    return { results: stored ? [{ payload: stored }] : [] };
  };
  const options = {
    env,
    directory,
    activeId,
    candidateId,
    artifactId: "456",
    query,
    lock: async () => ({ held: true }),
    staged: async () => ({
      candidate: {
        version: {
          annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
          resources: {
            bindings: [
              { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
            ],
          },
        },
      },
    }),
  };
  const receipt = await recordScanCutoverEvidence(options);
  assert.equal(receipt.backupSha256, backupSha256);
  assert.equal(JSON.parse(stored).candidateId, candidateId);
  fs.writeFileSync(path.join(download, "database.sql"), "changed");
  await assert.rejects(recordScanCutoverEvidence(options));
  assert.equal(writes, 1);
});
