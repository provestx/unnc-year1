// Fixed metadata and one recovery-target SELECT only. This never grants admission.
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";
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
  for (const [label, bucket] of [
    ["originals", target.originals],
    ["clean", target.clean],
  ])
    await check(label + "PrivateBucket", async () => {
      const [metadata, managed, custom] = await Promise.all([
        read(`/r2/buckets/${bucket}`, { method: "GET" }),
        read(`/r2/buckets/${bucket}/domains/managed`, { method: "GET" }),
        read(`/r2/buckets/${bucket}/domains/custom`, { method: "GET" }),
      ]);
      return (
        metadata?.name === bucket &&
        metadata.storage_class === "Standard" &&
        managed?.enabled === false &&
        Array.isArray(custom?.domains) &&
        custom.domains.length === 0
      );
    });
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
    // These metadata reads do not exercise token edits, capacity, restoration,
    // writer freezing, recoverable keys or any opaque native proof.
    unverified: [
      "tokenWriteCapabilities",
      "restoreCapacity",
      "nativeGuardAndWriterHooks",
      "recoverableProtectionKey",
      "completeRestoreProof",
      "productionD1AtomicRollback",
    ],
    releaseAuthorized: false,
    productionRpoZeroEstablished: false,
  });
}
