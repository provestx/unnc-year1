// Exact successor transform only. No CLI, remote discovery or credentials.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { migrationDigest } from "./production-migration-ledger.mjs";
export const PERSONAL_MIGRATION = Object.freeze({
  id: "0013",
  dependsOn: "0012",
  kind: "personal-materials-rebuild-v1",
  path: "cloud/migrations/0013-personal-materials.sql",
  sha256: "7e75a1d5f537162ea3b59883b54f06979e4597025cfdb72f44b708937f0b18bb",
});
import { personalMigrationStatementHashes as statementHashes } from "../lib/release/personal-migration-contract.mjs";
const profileHash =
  "ccf13b0452e8f4e278594cffeef31a062ca4b8ff1f1d110e3929b060c0e07357";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function personalSchemaProfiles() {
  const bytes = fs.readFileSync(
    new URL("./personal-schema-profiles.json", import.meta.url),
  );
  if (sha(bytes) !== profileHash) throw Error("Personal schema contract drift");
  return JSON.parse(bytes);
}
export function reviewedPersonalTransform(readSql) {
  const sql =
    readSql === undefined
      ? fs.readFileSync(
          new URL("../" + PERSONAL_MIGRATION.path, import.meta.url),
          "utf8",
        )
      : readSql(PERSONAL_MIGRATION);
  if (typeof sql !== "string" || sha(sql) !== PERSONAL_MIGRATION.sha256)
    throw Error("Personal transform SQL hash drift");
  const statements = sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    statements.length !== statementHashes.length ||
    statements.some((s, i) => sha(s) !== statementHashes[i])
  )
    throw Error("Personal transform statement drift");
  return Object.freeze({
    ...PERSONAL_MIGRATION,
    statements: Object.freeze(statements),
    statementHashes,
  });
}
export function personalCatalogHash(rows) {
  return migrationDigest(
    rows
      .filter(
        (r) =>
          !r.name.startsWith("sqlite_") &&
          !["_cf_KV", "_cf_METADATA"].includes(r.name) &&
          !new Set([
            "workbench_migration_journal",
            "workbench_migration_journal_update_immutable",
            "workbench_migration_journal_delete_immutable",
            "workbench_migration_journal_insert_immutable",
          ]).has(r.name),
      )
      .map(({ name, type, sql }) => ({ name, type, sql }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
}
