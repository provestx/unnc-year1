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
const statementHashes = Object.freeze([
  "742fd31f454e9db2d3542942571e16b9c2a258b656612158776281f1abd03a3c",
  "00701192721ece4f1ba1ed4cfef33348c9f13b0aa3d293cedb8e12962315e827",
  "eaa3c556df669ad517119bfd07de80ba1291da2860832ea2dbd6ac16eee04edb",
  "26348078f5c4de88822a158fbe0e6eab8a18b1f0aed1c0f1c6cfada6a7ad5604",
  "885d872c1533985e38d503defa0383c6d2a8f42d4f23221485d519f0d1dd91e0",
  "211f81bd034404cd7cd41aca1a243664a69ec784c9710cab3c1b1111020af178",
  "a041fa98d0a4f42581c305042ddfdd80c75a1a187356a0ebd713de5b8f5c7dd5",
  "154504bc00f57efbd4bef4d48b2b855c467f83ec770c05fcedeee8b1dbe8f8a5",
  "2e61c4fcfdfd016e47eaee5dfe4903be031e9a55ef8bdde062222eee47d908af",
  "2872e39cac0873fa4663f8ef6b92e048449ad0eee51ff14289154fd4c4272734",
  "cca33a6522d5e3cb109482772e9cd38786224bd90f243397754d78c772ccf1ee",
]);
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
