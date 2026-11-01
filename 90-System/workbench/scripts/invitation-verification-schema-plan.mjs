// Fixed local proposal; no production operation or credential access.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
export const INVITATION_VERIFICATION_MIGRATION = Object.freeze({
  id: "0017",
  dependsOn: "0016",
  path: "cloud/migrations/0017-invitation-verification.sql",
  sha256: "bccc1c704f3dde74899f252da922fc87f3abf896fd0fece8a83142f21293670a",
});
export function invitationVerificationSchemaPlan(
  readSql = () =>
    readFileSync(
      new URL("../" + INVITATION_VERIFICATION_MIGRATION.path, import.meta.url),
      "utf8",
    ),
) {
  const sql = readSql();
  if (
    typeof sql !== "string" ||
    createHash("sha256").update(sql).digest("hex") !==
      INVITATION_VERIFICATION_MIGRATION.sha256
  )
    throw Error("Invitation migration SQL hash drift");
  const statements = sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    statements.length !== 7 ||
    statements.some(
      (s) =>
        !/^ALTER TABLE registration_email_invites ADD COLUMN verification_[a-z_]+ (?:TEXT|INTEGER(?: NOT NULL DEFAULT 0)?)$/.test(
          s,
        ),
    )
  )
    throw Error("Invitation migration statements invalid");
  return Object.freeze({
    ...INVITATION_VERIFICATION_MIGRATION,
    sql,
    statements: Object.freeze(statements),
  });
}
