// Called only after the official same-run Actions download step. It verifies
// downloaded bytes against the exact files produced by the backup step.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
const hashFile = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};
export async function verifyScanBackupArtifact({
  artifactId,
  runId,
  sourceSha,
  backupSha256,
  directory,
  env = process.env,
}) {
  if (
    !/^[1-9][0-9]*$/.test(artifactId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_RUN_ID !== runId ||
    env.GITHUB_SHA !== sourceSha ||
    env.RELEASE_BACKUP_ARTIFACT_ID !== artifactId ||
    typeof env.RELEASE_VERIFIED_BACKUP_DIR !== "string"
  )
    return false;
  const downloaded = fs.realpathSync(env.RELEASE_VERIFIED_BACKUP_DIR),
    original = fs.realpathSync(directory);
  if (
    downloaded === original ||
    fs.readdirSync(downloaded).sort().join(",") !== "database.sql,recovery.json"
  )
    return false;
  if (
    !fs
      .readFileSync(path.join(downloaded, "recovery.json"))
      .equals(fs.readFileSync(path.join(original, "recovery.json")))
  )
    return false;
  return (
    (await hashFile(path.join(downloaded, "database.sql"))) === backupSha256
  );
}
