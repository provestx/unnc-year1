// Offline review only. This exports no production executor or remote access.
import fs from "node:fs";
import { createHash } from "node:crypto";

export const EMAIL_VERIFICATION_MIGRATION = Object.freeze({
  id: "0016",
  dependsOn: "0015",
  path: "cloud/migrations/0016-email-verification.sql",
  sha256: "48901f81a7ba76c38aab9a7987e6c03f966dd6b6b9a2032961268e661e007285",
  productionRegistered: false,
  localBackupProfile: "email-0016-v1",
  backupProfileReady: false,
});

export function emailVerificationSchemaPlan(
  readSql = () =>
    fs.readFileSync(
      new URL("../" + EMAIL_VERIFICATION_MIGRATION.path, import.meta.url),
      "utf8",
    ),
) {
  const sql = readSql();
  if (
    typeof sql !== "string" ||
    createHash("sha256").update(sql).digest("hex") !==
      EMAIL_VERIFICATION_MIGRATION.sha256
  )
    throw Error("Email verification migration SQL hash drift");
  return Object.freeze({ ...EMAIL_VERIFICATION_MIGRATION, sql });
}
