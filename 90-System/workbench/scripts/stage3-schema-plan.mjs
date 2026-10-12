import fs from "node:fs";
import { createHash } from "node:crypto";
// Read-only, unregistered proposal export. The disposable preview/test caller
// alone applies these statements; no remote DB discovery or apply CLI exists.
export function stage3SchemaPlan() {
  const name = "0009-private-learning.sql";
  const sql = fs.readFileSync(
    new URL("../cloud/migrations/stage3-drafts/" + name, import.meta.url),
    "utf8",
  );
  const withoutComments = sql.replace(/--[^\n]*/g, "");
  const triggers = [
    ...withoutComments.matchAll(/CREATE TRIGGER\b[\s\S]*?\bEND;/g),
  ].map(([text]) => text);
  const ordinary = withoutComments.replace(
    /CREATE TRIGGER\b[\s\S]*?\bEND;/g,
    "",
  );
  const statements = [
    ...ordinary
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean),
    ...triggers,
  ];
  if (statements.some((s) => !/^CREATE (?:TABLE|INDEX|TRIGGER)\b/.test(s)))
    throw new Error("Unexpected stage3 proposal statement");
  return {
    name,
    sql,
    statements,
    sha256: createHash("sha256").update(sql).digest("hex"),
  };
}
