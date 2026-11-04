// Local, immutable proposal. Production execution remains coordinated separately.
import fs from "node:fs";
import { createHash } from "node:crypto";

export const COURSE_PREFERENCES_MIGRATION = Object.freeze({
  id: "course-preferences-v1",
  path: "cloud/migrations/stage3-drafts/private-course-preferences.sql",
  sha256: "a8dfe6624cb7d2ba704b017d93cd5232840caaeec9ed65f1b26344505de504a4",
  requiresTables: Object.freeze(["course_catalog"]),
  createsTables: Object.freeze([
    "private_course_preferences",
    "private_course_preference_receipts",
  ]),
  backupProfile: "course-preferences-v1",
  backupProfilePredecessor: "scoped-email-0020-v1",
});

export function coursePreferencesSchemaPlan(
  readSql = () =>
    fs.readFileSync(
      new URL("../" + COURSE_PREFERENCES_MIGRATION.path, import.meta.url),
      "utf8",
    ),
) {
  const sql = readSql();
  if (
    typeof sql !== "string" ||
    createHash("sha256").update(sql).digest("hex") !==
      COURSE_PREFERENCES_MIGRATION.sha256
  )
    throw Error("Course preferences migration SQL hash drift");
  return Object.freeze({
    ...COURSE_PREFERENCES_MIGRATION,
    sql,
    executable: false,
  });
}
