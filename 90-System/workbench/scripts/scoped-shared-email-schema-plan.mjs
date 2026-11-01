// Fixed schema plan: only the two captured account IDs may share one address.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
export const SCOPED_SHARED_EMAIL_MIGRATION = Object.freeze({
  id: "0020",
  dependsOn: "0019",
  path: "cloud/migrations/0020-scoped-shared-email.sql",
  sha256: "dc89249a4571781c306e886b7a80eeabee3bf1f818d91348cb75419ccf50530f",
});
export function scopedSharedEmailSchemaPlan() {
  const sql = readFileSync(
    new URL("../" + SCOPED_SHARED_EMAIL_MIGRATION.path, import.meta.url),
    "utf8",
  );
  if (
    createHash("sha256").update(sql).digest("hex") !==
    SCOPED_SHARED_EMAIL_MIGRATION.sha256
  )
    throw Error("Shared email migration SQL hash drift");
  const statements = sql
    .split(/^-- statement-breakpoint\s*$/m)
    .map((part) =>
      part
        .replace(/^--[^\n]*\n/gm, "")
        .trim()
        .replace(/;\s*$/, ""),
    )
    .filter(Boolean);
  if (
    statements.length !== 11 ||
    !/^CREATE TABLE trusted_shared_email_accounts\b/.test(statements[0]) ||
    !/^CREATE TABLE verified_account_emails\s*\(/.test(statements[3])
  )
    throw Error("Shared email migration plan invalid");
  return Object.freeze({
    ...SCOPED_SHARED_EMAIL_MIGRATION,
    statements: Object.freeze(statements),
  });
}
