// Offline catalog prediction only. No SQL, database authority or transport runs.
import {
  migrationDigest,
  migrationSchemaHash,
  reviewedMigrationSteps,
} from "./production-migration-ledger.mjs";

const sha = /^[a-f0-9]{64}$/;
const catalogQuery =
  "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name";
const types = new Set(["table", "index", "trigger", "view"]);
const refused = () => {
  throw new Error("Migrated production schema unavailable or mismatched");
};

// The producer supplies the candidate's real productionSchemaHash export. Keep
// its filtering/canonicalization in one place instead of substituting the
// migration ledger's similar but different schema-hash algorithm.
export async function expectedMigratedProductionSchema(
  migration,
  { productionSchemaHash } = {},
) {
  try {
    const baseline = structuredClone(migration);
    const steps = reviewedMigrationSteps();
    if (
      typeof productionSchemaHash !== "function" ||
      baseline?.baselineMigration !== "0005" ||
      !sha.test(baseline.initialSchemaHash ?? "") ||
      !Array.isArray(baseline.initialCatalog) ||
      migrationSchemaHash(baseline.initialCatalog) !==
        baseline.initialSchemaHash ||
      migrationDigest(baseline.migrations) !==
        migrationDigest(steps.map(({ id, sha256 }) => ({ id, sha256 })))
    )
      refused();

    const objects = new Map();
    for (const row of baseline.initialCatalog) {
      if (
        !row ||
        typeof row.name !== "string" ||
        !row.name.length ||
        row.name.includes("\0") ||
        !types.has(row.type) ||
        typeof row.sql !== "string" ||
        !row.sql.trim() ||
        objects.has(row.name.toLowerCase())
      )
        refused();
      objects.set(row.name.toLowerCase(), {
        name: row.name,
        type: row.type,
        sql: row.sql,
      });
    }
    for (const step of steps) {
      for (const definition of step.definitions) {
        const existing = objects.get(definition.name.toLowerCase());
        if (existing) {
          // These fixed business names are outside the ledger's internal-object
          // exclusions, so its single-object hash compares normalized DDL/type.
          if (
            existing.name !== definition.name ||
            migrationSchemaHash([existing]) !==
              migrationSchemaHash([definition])
          )
            refused();
        } else {
          objects.set(definition.name.toLowerCase(), { ...definition });
        }
      }
    }
    const catalog = [...objects.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const database = Object.freeze({
      prepare(query) {
        if (query !== catalogQuery) refused();
        return Object.freeze({
          all: async () => ({
            success: true,
            results: structuredClone(catalog),
          }),
        });
      },
    });
    const schemaHash = await productionSchemaHash(database);
    if (!sha.test(schemaHash ?? "")) refused();
    return Object.freeze({
      schemaHash,
      catalog: Object.freeze(catalog.map((row) => Object.freeze(row))),
    });
  } catch {
    refused();
  }
}

export async function assertMigratedProductionSchemaHash({
  migration,
  schemaHash,
  productionSchemaHash,
} = {}) {
  if (!sha.test(schemaHash ?? "")) refused();
  const expected = await expectedMigratedProductionSchema(migration, {
    productionSchemaHash,
  });
  if (schemaHash !== expected.schemaHash) refused();
  return expected;
}
