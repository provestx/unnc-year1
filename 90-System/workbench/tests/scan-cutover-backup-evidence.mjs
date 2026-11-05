import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { databaseId } from "../scripts/release-backup.mjs";
import { verifyScanBackupArtifact } from "../scripts/verify-scan-backup-artifact.mjs";
import { recordScanCutoverEvidence } from "../scripts/record-scan-cutover-evidence.mjs";
const sha = "a".repeat(40),
  candidateId = "11111111-1111-4111-8111-111111111111",
  activeId = "22222222-2222-4222-8222-222222222222";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_SHA: sha,
  EXPECTED_RELEASE_SHA: sha,
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
  UNNC_LEASE_OWNER: "release:123",
  GH_TOKEN: "synthetic",
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
test("publisher verifies private artifact bytes and binds evidence under its lease", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cutover-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "database.sql"), "synthetic backup only");
  fs.writeFileSync(
    path.join(dir, "recovery.json"),
    JSON.stringify({
      databaseId,
      sha,
      capturedAt: new Date().toISOString(),
      recovery: { bookmark: "synthetic" },
    }),
  );
  execFileSync("zip", ["-q", "artifact.zip", "database.sql", "recovery.json"], {
    cwd: dir,
  });
  const zip = fs.readFileSync(path.join(dir, "artifact.zip")),
    backupSha256 = digest(fs.readFileSync(path.join(dir, "database.sql")));
  const meta = {
    id: 456,
    workflow_run: { id: 123, head_sha: sha },
    expired: false,
    size_in_bytes: zip.length,
    digest: `sha256:${digest(zip)}`,
  };
  const request = async (url) =>
    url.endsWith("/zip") ? new Response(zip) : Response.json(meta);
  assert.equal(
    await verifyScanBackupArtifact({
      artifactId: "456",
      runId: "123",
      sourceSha: sha,
      backupSha256,
      directory: dir,
      env,
      request,
    }),
    true,
  );
  assert.equal(
    await verifyScanBackupArtifact({
      artifactId: "456",
      runId: "123",
      sourceSha: sha,
      backupSha256: "f".repeat(64),
      directory: dir,
      env,
      request,
    }),
    false,
  );
  let stored = null,
    writes = 0;
  const query = async (sql, params) => {
    if (sql.startsWith("INSERT")) {
      writes++;
      stored ??= params[0];
      return { results: [] };
    }
    return { results: stored ? [{ payload: stored }] : [] };
  };
  const options = {
    env,
    directory: dir,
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
    verifyArtifact: (args) => verifyScanBackupArtifact({ ...args, request }),
  };
  const receipt = await recordScanCutoverEvidence(options);
  assert.equal(receipt.backupSha256, backupSha256);
  assert.equal(JSON.parse(stored).candidateId, candidateId);
  await recordScanCutoverEvidence(options);
  assert.equal(writes, 2);
  fs.writeFileSync(path.join(dir, "database.sql"), "changed");
  await assert.rejects(recordScanCutoverEvidence(options));
  assert.equal(writes, 2);
});
