// Fixed successor proposal for local review only. This does not grant or perform
// a production migration; the earlier immutable release contracts stay frozen.
import fs from "node:fs";
import { createHash } from "node:crypto";

export const REVIEW_PREFERENCES_MIGRATION = Object.freeze({
  id: "0014",
  dependsOn: "0013",
  path: "cloud/migrations/0014-review-preferences.sql",
  sha256: "7261d6af8aa25cfc797cbca3a2f8b2ce5f111d866fd18d13a0d8e14b311234a9",
  backupProfile: "review-0014-v1",
});

export const TASK_MATERIAL_MIGRATION = Object.freeze({
  id: "0015",
  dependsOn: "0014",
  path: "cloud/migrations/0015-task-manual-material.sql",
  sha256: "b46308f9482e6f6d7d72fcc974757e95702d30d788c2daa1c110448c8019b99d",
  backupProfile: "task-material-0015-v1",
});

export function taskMaterialSchemaPlan(
  readSql = () =>
    fs.readFileSync(
      new URL("../" + TASK_MATERIAL_MIGRATION.path, import.meta.url),
      "utf8",
    ),
) {
  const sql = readSql();
  if (
    typeof sql !== "string" ||
    createHash("sha256").update(sql).digest("hex") !==
      TASK_MATERIAL_MIGRATION.sha256
  )
    throw Error("Task material migration SQL hash drift");
  return { ...TASK_MATERIAL_MIGRATION, sql };
}

// A fixed local proposal only. Neither step is registered with an executor.
// Existing 0005 and 0013 approval contracts must never be reinterpreted.
export function reviewTaskSuccessorPlans(
  readSql = (step) =>
    fs.readFileSync(new URL("../" + step.path, import.meta.url), "utf8"),
) {
  return [REVIEW_PREFERENCES_MIGRATION, TASK_MATERIAL_MIGRATION].map((step) => {
    const sql = readSql(step);
    if (
      typeof sql !== "string" ||
      createHash("sha256").update(sql).digest("hex") !== step.sha256
    )
      throw Error(`Review task migration ${step.id} SQL hash drift`);
    return Object.freeze({ ...step, sql });
  });
}
