// Fixed additive proposal; reading this module does not run a migration.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
export const TUTORIAL_COMPLETION_MIGRATION = Object.freeze({
  id: "0018",
  dependsOn: "0017",
  path: "cloud/migrations/0018-tutorial-completion.sql",
  sha256: "7c9ff849532cdfda86239335ebfc6442374b78b002c58f060900ecbceb691015",
});
export function tutorialCompletionSchemaPlan() {
  const sql = readFileSync(
    new URL("../" + TUTORIAL_COMPLETION_MIGRATION.path, import.meta.url),
    "utf8",
  );
  if (
    createHash("sha256").update(sql).digest("hex") !==
    TUTORIAL_COMPLETION_MIGRATION.sha256
  )
    throw Error("Tutorial migration SQL hash drift");
  const statements = sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    statements.length !== 1 ||
    !/^CREATE TABLE private_learning_tutorial_completion\s*\(/.test(
      statements[0],
    )
  )
    throw Error("Tutorial migration statements invalid");
  return Object.freeze({
    ...TUTORIAL_COMPLETION_MIGRATION,
    sql,
    statements: Object.freeze(statements),
  });
}
