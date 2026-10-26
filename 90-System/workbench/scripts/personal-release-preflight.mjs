// Fixed schema/journal metadata only; no user content or secret values.
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";
import {
  personalCatalogHash,
  personalSchemaProfiles,
} from "./personal-materials-transform.mjs";
import { reviewedMigrationSteps } from "./production-migration-ledger.mjs";
export const sourceSchemaQuery =
  "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name";
export const sourceJournalQuery =
  "SELECT migration_id,sql_hash FROM workbench_migration_journal ORDER BY migration_id";
export const restoreSchemaQuery =
  "SELECT type,name FROM sqlite_schema WHERE lower(name) NOT GLOB 'sqlite_*' AND name NOT IN ('_cf_METADATA','_cf_KV') AND sql IS NOT NULL ORDER BY type,name";
export async function inspectPersonalReleasePrerequisites({ read } = {}) {
  if (typeof read !== "function")
    throw Error("PERSONAL_PREFLIGHT_TRANSPORT_MISSING");
  const checks = {},
    blockers = [];
  const check = async (name, action) => {
    try {
      checks[name] = await action();
      if (!checks[name]) blockers.push(name);
    } catch {
      checks[name] = false;
      blockers.push(name);
    }
  };
  const database = async (id, name) => {
    const actual = await read(`/d1/database/${id}`, { method: "GET" });
    return actual?.uuid === id && actual.name === name;
  };
  await check("productionDatabaseIdentity", () =>
    database(target.databaseId, target.databaseName),
  );
  await check("restoreDatabaseIdentity", () =>
    database(target.restoreDatabaseId, target.restoreDatabaseName),
  );
  if (checks.restoreDatabaseIdentity)
    await check("restoreTargetEmpty", async () => {
      const result = await read(
        `/d1/database/${target.restoreDatabaseId}/query`,
        {
          method: "POST",
          body: JSON.stringify({ sql: restoreSchemaQuery, params: [] }),
          headers: { "Content-Type": "application/json" },
        },
      );
      return (
        Array.isArray(result) &&
        result.length === 1 &&
        result[0].success === true &&
        Array.isArray(result[0].results) &&
        result[0].results.length === 0
      );
    });
  else {
    checks.restoreTargetEmpty = false;
    blockers.push("restoreTargetEmpty");
  }
  const sourceRows = async (sql) => {
    const result = await read(`/d1/database/${target.databaseId}/query`, {
      method: "POST",
      body: JSON.stringify({ sql, params: [] }),
      headers: { "Content-Type": "application/json" },
    });
    if (
      !Array.isArray(result) ||
      result.length !== 1 ||
      result[0].success !== true ||
      !Array.isArray(result[0].results)
    )
      throw Error("PERSONAL_SOURCE_METADATA_INVALID");
    return result[0].results;
  };
  if (checks.productionDatabaseIdentity) {
    await check(
      "production0012Catalog",
      async () =>
        personalCatalogHash(await sourceRows(sourceSchemaQuery)) ===
        personalSchemaProfiles().beforeCatalogHash,
    );
    await check("production0012Journal", async () => {
      const actual = await sourceRows(sourceJournalQuery);
      const expected = reviewedMigrationSteps().map(({ id, sha256 }) => ({
        migration_id: id,
        sql_hash: sha256,
      }));
      return (
        JSON.stringify(
          actual.map(({ migration_id, sql_hash }) => ({
            migration_id,
            sql_hash,
          })),
        ) === JSON.stringify(expected)
      );
    });
  } else {
    for (const name of ["production0012Catalog", "production0012Journal"]) {
      checks[name] = false;
      blockers.push(name);
    }
  }
  await check("activeResourceBindings", async () => {
    const settings = await read(
      `/workers/scripts/${target.workerName}/settings`,
      { method: "GET" },
    );
    if (!Array.isArray(settings?.bindings)) return false;
    const bindings = settings.bindings;
    const exact = (name, type, field, value) => {
      const matched = bindings.filter((item) => item?.name === name);
      return (
        matched.length === 1 &&
        matched[0].type === type &&
        matched[0][field] === value
      );
    };
    return (
      exact("DB", "d1", "id", target.databaseId) &&
      exact(
        "MATERIAL_ORIGINALS",
        "r2_bucket",
        "bucket_name",
        target.originals,
      ) &&
      exact("MATERIAL_CLEAN", "r2_bucket", "bucket_name", target.clean)
    );
  });
  return Object.freeze({
    schemaVersion: "unnc-personal-release-preflight-v1",
    targets: target,
    checks: Object.freeze(checks),
    blockers: Object.freeze(blockers),
    observationsComplete: blockers.length === 0,
    // Metadata alone does not establish a working backup, migration or deployment.
    unverified: [
      "tokenWriteCapabilities",
      "restoreCapacity",
      "sourceExportRestoreComparison",
      "migrationAndTestedArtifactRelease",
      "productionD1AtomicRollback",
    ],
    releaseAuthorized: false,
    productionRpoZeroEstablished: false,
  });
}
