// Read-only candidate. This does not authorize or run a production migration.
import fs from "node:fs";
import { createHash } from "node:crypto";

export const LARGE_UPLOAD_SCHEMA = Object.freeze({
  id: "0024",
  dependsOn: "0023",
  path: "cloud/migrations/stage2-drafts/0024-large-upload.sql",
  sha256: "cea51a26b75ee871af26e9f8d7426437e35fcb6fa7eebe43fcf84e4db328c1b1",
  table: "material_large_upload_operations",
});

export function largeUploadSchemaPlan(
  readSql = () =>
    fs.readFileSync(
      new URL("../" + LARGE_UPLOAD_SCHEMA.path, import.meta.url),
      "utf8",
    ),
) {
  const sql = readSql();
  if (
    typeof sql !== "string" ||
    createHash("sha256").update(sql).digest("hex") !==
      LARGE_UPLOAD_SCHEMA.sha256
  )
    throw new Error("Large upload migration SQL hash drift");
  const statements = sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    statements.length !== 1 ||
    !/^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+material_large_upload_operations\s*\(/i.test(
      statements[0],
    )
  )
    throw new Error("Unexpected large upload migration");
  return Object.freeze({
    ...LARGE_UPLOAD_SCHEMA,
    sql,
    statements: Object.freeze(statements),
  });
}
