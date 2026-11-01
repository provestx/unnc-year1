// Fixed additive proposal; reading this module does not run a migration.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
export const REGISTRATION_EMAIL_MIGRATION = Object.freeze({
  id: "0019",
  dependsOn: "0018",
  path: "cloud/migrations/0019-registration-email-verification.sql",
  sha256: "3e338234e29201a38c214ef456c0f1940ed29d46789d3cfc6fe9da92c181cffa",
});
export function registrationEmailSchemaPlan() {
  const sql = readFileSync(
    new URL("../" + REGISTRATION_EMAIL_MIGRATION.path, import.meta.url),
    "utf8",
  );
  if (
    createHash("sha256").update(sql).digest("hex") !==
    REGISTRATION_EMAIL_MIGRATION.sha256
  )
    throw Error("Registration migration SQL hash drift");
  const statements = sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    statements.length !== 1 ||
    !/^CREATE TABLE registration_email_challenges\s*\(/.test(statements[0])
  )
    throw Error("Registration migration statements invalid");
  return Object.freeze({
    ...REGISTRATION_EMAIL_MIGRATION,
    sql,
    statements: Object.freeze(statements),
  });
}
