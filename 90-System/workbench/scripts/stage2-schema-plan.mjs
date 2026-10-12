import fs from "node:fs";
import { createHash } from "node:crypto";

// Read-only plan export. No database, network, credentials, apply command or CLI.
export const STAGE2_DRAFT_FILES = Object.freeze([
  "0006-stage2-identity-audit.sql",
  "0007-stage2-materials.sql",
  "0008-stage2-intake-sharing.sql",
]);
export function stage2SchemaPlan() {
  return STAGE2_DRAFT_FILES.map((name) => {
    const sql = fs.readFileSync(
      new URL("../cloud/migrations/stage2-drafts/" + name, import.meta.url),
      "utf8",
    );
    if (
      /\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|REPLACE|TRIGGER)\b/i.test(
        sql.replace(/--[^\n]*/g, ""),
      )
    )
      throw new Error("Stage 2 drafts must contain additive schema only");
    return {
      name,
      sql,
      sha256: createHash("sha256").update(sql).digest("hex"),
    };
  });
}

function canonicalDdl(value) {
  return value
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/;\s*$/, "")
    .trim();
}
export function stage2SchemaObjects() {
  return stage2SchemaPlan().flatMap(({ sql }) => {
    const stripped = sql.replace(/--[^\n]*/g, "");
    const definitions = [
      ...stripped.matchAll(
        /CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\s+([a-z_]+)\b[^;]*;/g,
      ),
    ];
    return definitions.map(([ddl, kind, name]) => ({
      name,
      type: kind.toLowerCase(),
      ddl: canonicalDdl(ddl),
    }));
  });
}
// Read-only catalog inspection. Caller supplies sqlite_master rows; no DDL runs.
export function inspectStage2DraftCatalog(
  catalog,
  { requireAll = false } = {},
) {
  const expected = stage2SchemaObjects();
  for (const item of expected) {
    const existing = catalog.find((row) => row.name === item.name);
    if (!existing) {
      if (requireAll)
        throw new Error("Missing Stage 2 draft object: " + item.name);
      continue;
    }
    if (
      existing.type !== item.type ||
      typeof existing.sql !== "string" ||
      canonicalDdl(existing.sql) !== item.ddl
    )
      throw new Error("Incompatible Stage 2 draft object: " + item.name);
  }
  return {
    objects: expected.length,
    present: expected.filter((item) =>
      catalog.some((row) => row.name === item.name),
    ).length,
  };
}
