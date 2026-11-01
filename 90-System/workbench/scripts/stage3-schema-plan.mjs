import fs from "node:fs";
import { createHash } from "node:crypto";
// Read-only, unregistered proposal export. The disposable preview/test caller
// alone applies these statements; no remote DB discovery or apply CLI exists.
export function stage3SchemaPlan(name = "0009-private-learning.sql", sql) {
  if (
    ![
      "0009-private-learning.sql",
      "0010-owner-material-lifecycle.sql",
      "0011-release-maintenance.sql",
      "0012-ai-daily-usage.sql",
      "0014-review-preferences.sql",
      "0015-task-manual-material.sql",
      "0016-email-verification.sql",
    ].includes(name)
  )
    throw new Error("Unknown unregistered proposal");
  if (sql === undefined)
    sql = fs.readFileSync(
      new URL("../cloud/migrations/" + name, import.meta.url),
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
  if (
    statements.some(
      (s) => !/^CREATE (?:TABLE|(?:UNIQUE )?INDEX|TRIGGER)\b/.test(s),
    )
  )
    throw new Error("Unexpected stage3 proposal statement");
  return {
    name,
    sql,
    statements,
    sha256: createHash("sha256").update(sql).digest("hex"),
  };
}
