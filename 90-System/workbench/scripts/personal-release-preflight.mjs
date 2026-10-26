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
export async function inspectPersonalReleasePrerequisites({
  read,
  diagnosticOnly = false,
} = {}) {
  if (typeof read !== "function")
    throw Error("PERSONAL_PREFLIGHT_TRANSPORT_MISSING");
  const checks = {},
    blockers = [];
  const metadata = {
    productionCatalog: { state: "not-read" },
    productionJournal: { state: "not-read" },
    restoreCatalog: { state: "not-read" },
  };
  const rows = async (id, sql, observation) => {
    observation.state = "unavailable";
    let result;
    try {
      result = await read(`/d1/database/${id}/query`, {
        method: "POST",
        body: JSON.stringify({ sql, params: [] }),
        headers: { "Content-Type": "application/json" },
      });
    } catch (error) {
      if (Number.isInteger(error?.httpStatus))
        observation.httpStatus = error.httpStatus;
      throw error;
    }
    if (
      !Array.isArray(result) ||
      result.length !== 1 ||
      result[0].success !== true ||
      !Array.isArray(result[0].results) ||
      result[0].results.length > 500
    ) {
      observation.state = "invalid-response";
      throw Error("PERSONAL_METADATA_INVALID");
    }
    return result[0].results;
  };
  const catalog = (values, withSql = false) =>
    values.map((row) => {
      if (
        !row ||
        !["table", "index", "trigger", "view"].includes(row.type) ||
        typeof row.name !== "string" ||
        row.name.length > 128 ||
        (withSql && (typeof row.sql !== "string" || row.sql.length > 64000))
      )
        throw Error("PERSONAL_CATALOG_METADATA_INVALID");
      return {
        name: row.name,
        type: row.type,
        ...(withSql ? { sql: row.sql } : {}),
      };
    });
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
  if (!diagnosticOnly) {
    await check("productionDatabaseIdentity", () =>
      database(target.databaseId, target.databaseName),
    );
  }
  if (diagnosticOnly)
    await check("restoreCatalogRead", async () => {
      const observed = metadata.restoreCatalog;
      const objects = catalog(
        await rows(target.restoreDatabaseId, restoreSchemaQuery, observed),
      );
      Object.assign(observed, {
        state: objects.length ? "nonempty" : "empty",
        objects,
      });
      return true;
    });
  if (diagnosticOnly || checks.productionDatabaseIdentity) {
    await check("production0012Catalog", async () => {
      const observed = metadata.productionCatalog;
      const objects = catalog(
        await rows(target.databaseId, sourceSchemaQuery, observed),
        true,
      );
      const actualHash = personalCatalogHash(objects),
        profiles = personalSchemaProfiles(),
        expectedHash = profiles.beforeCatalogHash;
      const profile = [profiles, ...(profiles.compatibleCatalogs ?? [])].find(
        (pair) => pair.beforeCatalogHash === actualHash,
      );
      const matched = profile !== undefined;
      Object.assign(observed, {
        state: matched ? "matched" : "mismatch",
        expectedHash,
        actualHash,
        ...(profile?.id ? { matchedProfile: profile.id } : {}),
        ...(matched ? {} : { objects }),
      });
      return matched;
    });
    if (!diagnosticOnly)
      await check("production0012Journal", async () => {
        const observed = metadata.productionJournal;
        const actual = (
          await rows(target.databaseId, sourceJournalQuery, observed)
        ).map(({ migration_id, sql_hash }) => {
          if (
            !/^[0-9]{4}$/.test(migration_id) ||
            !/^[a-f0-9]{64}$/.test(sql_hash)
          )
            throw Error("PERSONAL_JOURNAL_METADATA_INVALID");
          return { migration_id, sql_hash };
        });
        const expected = reviewedMigrationSteps().map(({ id, sha256 }) => ({
          migration_id: id,
          sql_hash: sha256,
        }));
        const matched = JSON.stringify(actual) === JSON.stringify(expected);
        Object.assign(observed, {
          state: matched ? "matched" : "mismatch",
          entries: actual,
        });
        return matched;
      });
  } else {
    for (const name of ["production0012Catalog", "production0012Journal"]) {
      checks[name] = false;
      blockers.push(name);
    }
  }
  if (!diagnosticOnly)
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
    scope: diagnosticOnly ? "schema-diagnostic" : "environment-metadata",
    targets: diagnosticOnly
      ? target
      : {
          accountId: target.accountId,
          workerName: target.workerName,
          databaseId: target.databaseId,
          databaseName: target.databaseName,
          originals: target.originals,
          clean: target.clean,
        },
    checks: Object.freeze(checks),
    // Only the three existing fixed SELECTs. Never settings values or row bodies.
    metadata: Object.freeze(metadata),
    blockers: Object.freeze(blockers),
    observationsComplete: blockers.length === 0,
    // Metadata alone does not establish a working backup, migration or deployment.
    unverified: [
      "tokenWriteCapabilities",
      "timeTravelBookmarkAndExport",
      "localReplay",
      "cloudImportRehearsal",
      "migrationAndTestedArtifactRelease",
      "productionD1AtomicRollback",
    ],
    releaseAuthorized: false,
    productionRpoZeroEstablished: false,
    cloudImportRehearsed: false,
    restBatchRollbackProven: false,
  });
}
