import fs from "node:fs";
import { createHash } from "node:crypto";
// Export only: callers must supply a disposable local database. No remote apply path.
export function personalMaterialsSchemaPlan() {
  const name = "0013-personal-materials.sql";
  const sql = fs.readFileSync(
    new URL("../cloud/migrations/" + name, import.meta.url),
    "utf8",
  );
  const statements = sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    name,
    sql,
    statements,
    sha256: createHash("sha256").update(sql).digest("hex"),
  };
}
