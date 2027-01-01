// Repository DDL for disposable local test databases only. This module has no
// database discovery, credentials, network or production migration entrypoint.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { stage2SchemaPlan } from "../../scripts/stage2-schema-plan.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
import { personalMaterialsSchemaPlan } from "../../scripts/personal-materials-schema-plan.mjs";

export const TEST_SCHEMA_VERSION = "0015";
// Native Worker tests share the same forward SQL as deploy:quick. The
// historical "current" plan is also used to rehearse 0015 restores.
const nativeFiles = [
  "cloud/migrations/0018-tutorial-completion.sql",
  "cloud/migrations/stage3-drafts/0023-archived-ocr-revisions.sql",
  "drizzle/migrations/0026-exams.sql",
  "drizzle/migrations/0027-exam-ocr-pages.sql",
  "drizzle/migrations/0028-account-erasure.sql",
  "drizzle/migrations/0029-erasure-execution-prefix.sql",
];
const baseFiles = Object.freeze([
  "schema.sql",
  "migrations/0002-isolated-account-preview.sql",
  "migrations/0003-owner-task-content.sql",
  "migrations/0004-student-email.sql",
  "migrations/0005-password-reset.sql",
]);
const laterFiles = Object.freeze([
  "0009-private-learning.sql",
  "0010-owner-material-lifecycle.sql",
  "0011-release-maintenance.sql",
  "0012-ai-daily-usage.sql",
]);
function statements(sql) {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}
function orderedPlan() {
  return [
    ...baseFiles.map((name) => {
      const sql = fs.readFileSync(
        new URL("../../cloud/" + name, import.meta.url),
        "utf8",
      );
      return { name, sql, statements: statements(sql) };
    }),
    ...stage2SchemaPlan().map((step) => ({
      ...step,
      statements: statements(step.sql),
    })),
    ...laterFiles.map((name) => stage3SchemaPlan(name)),
    personalMaterialsSchemaPlan(),
    stage3SchemaPlan("0014-review-preferences.sql"),
    stage3SchemaPlan("0015-task-manual-material.sql"),
  ];
}
// Frozen historical cutoffs deliberately do not acquire future migrations.
// Stage 2's runtime fixtures exercise later proposals separately, including
// their absence/rejection paths; their explicit compatibility profiles retain
// only the lifecycle dependencies those tests already required.
export function createTestSchema({ profile = "current" } = {}) {
  let steps = orderedPlan();
  if (
    profile.startsWith("before-") &&
    /^before-00(?:0[2-9]|1[0-5])$/.test(profile)
  ) {
    const cutoff = Number(profile.slice(7));
    steps = steps.filter(
      ({ name }) =>
        name === "schema.sql" ||
        Number(name.match(/(?:^|\/)(\d{4})/)[1]) < cutoff,
    );
  } else if (["stage2-runtime", "stage2-runtime-personal"].includes(profile)) {
    steps = steps.slice(0, 8);
    if (profile === "stage2-runtime-personal")
      steps.push(personalMaterialsSchemaPlan());
    const lifecycle = stage3SchemaPlan(
      "0010-owner-material-lifecycle.sql",
    ).statements.filter((sql) =>
      /^CREATE (?:TABLE|INDEX) IF NOT EXISTS material_(?:lifecycle|receipts_version_scope)/.test(
        sql,
      ),
    );
    steps.push({
      name: "stage2-lifecycle-dependencies",
      sql: lifecycle.join(";\n") + ";",
      statements: lifecycle,
    });
    const ocrSql = fs.readFileSync(
      new URL(
        "../../cloud/migrations/stage3-drafts/0023-archived-ocr-revisions.sql",
        import.meta.url,
      ),
      "utf8",
    );
    steps.push({
      name: "0023-archived-ocr-revisions.sql",
      sql: ocrSql,
      statements: statements(ocrSql),
    });
  } else if (profile === "native") {
    for (const name of nativeFiles) {
      const sql = fs.readFileSync(
        new URL("../../" + name, import.meta.url),
        "utf8",
      );
      steps.push({
        name,
        sql,
        statements: name.includes("erasure")
          ? sql
              .replace(/--[^\n]*/g, "")
              .split(/;(?=\s*(?:CREATE|DROP|$))/)
              .filter((s) => s.trim())
          : statements(sql),
      });
    }
  } else if (profile !== "current") {
    throw Error("Unknown disposable test schema profile: " + profile);
  }
  const sql = steps.map((step) => step.sql).join("\n");
  return Object.freeze({
    profile,
    version:
      profile === "native"
        ? "0029"
        : profile === "before-0015"
          ? "0014"
          : TEST_SCHEMA_VERSION,
    files: Object.freeze(steps.map((step) => step.name)),
    steps: Object.freeze(
      steps.map(({ name, statements }) =>
        Object.freeze({ name, statements: Object.freeze(statements) }),
      ),
    ),
    sql,
    statements: Object.freeze(steps.flatMap((step) => step.statements)),
    sha256: createHash("sha256").update(sql).digest("hex"),
  });
}
// Local disposable account tests: schema.sql plus identity migrations read
// from cloud/migrations. Email verification files are applied afterwards so
// legacy-table snapshots stay stable. Does not apply 0021/0022/0025.
export function disposableAccountPreviewSchemaSql() {
  const cloud = new URL("../../cloud/", import.meta.url);
  return [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0004-student-email.sql",
    "migrations/0006-stage2-identity-audit.sql",
  ]
    .map((name) => fs.readFileSync(new URL(name, cloud), "utf8"))
    .join("\n");
}

export function disposableAccountEmailSchemaSql() {
  const migrationsDir = new URL("../../cloud/migrations/", import.meta.url);
  return ["0016", "0017", "0019"]
    .flatMap((prefix) =>
      fs
        .readdirSync(migrationsDir)
        .filter(
          (name) => name.startsWith(prefix + "-") && name.endsWith(".sql"),
        )
        .sort(),
    )
    .map((name) => fs.readFileSync(new URL(name, migrationsDir), "utf8"))
    .join("\n");
}
