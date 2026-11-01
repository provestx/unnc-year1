// Fixed successor proposal for local review only. This does not grant or perform
// a production migration; the earlier immutable release contracts stay frozen.
import fs from "node:fs";
import { createHash } from "node:crypto";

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
