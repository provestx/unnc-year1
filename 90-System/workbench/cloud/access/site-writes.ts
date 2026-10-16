import {
  hasSiteMaintenance,
  readSiteMaintenance,
  siteMaintenanceOpenChecks,
  siteMaintenanceResponse,
} from "./site-maintenance";
import { ReleaseMaintenanceError } from "../../lib/access/release-maintenance";

// Site-only assembly has no release-maintenance D1 wrapper. Keep the live
// request's trusted maintenance checks in the same transaction as its writes.
export async function commitSiteWrites<T = unknown>(
  db: D1Database,
  writes: readonly D1PreparedStatement[],
): Promise<D1Result<T>[]> {
  const checks = siteMaintenanceOpenChecks(db);
  if (!checks.length) return db.batch<T>([...writes]);
  const guards = checks.map((check) =>
    db
      .prepare(
        `SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE json('site-maintenance-write-rejected') END`,
      )
      .bind(...check.bindings),
  );
  try {
    const results = await db.batch<T>([...guards, ...writes, ...guards]);
    if (
      results.length !== writes.length + guards.length * 2 ||
      results.some((result) => result.success !== true)
    )
      throw new Error("Site write transaction did not return complete results");
    return results.slice(guards.length, results.length - guards.length);
  } catch (cause) {
    // Preserve the cause for existing username-conflict handling. A rejected
    // guarded commit must never become a validation error or a success receipt.
    const error = new ReleaseMaintenanceError("UNAVAILABLE");
    error.cause = cause;
    throw error;
  }
}

export async function runSiteWrite<T = unknown>(
  db: D1Database,
  write: D1PreparedStatement,
): Promise<D1Result<T>> {
  if (!hasSiteMaintenance(db)) return write.run<T>();
  return (await commitSiteWrites<T>(db, [write]))[0];
}

export async function siteWriteFailureResponse(db: D1Database) {
  if (!hasSiteMaintenance(db)) return null;
  try {
    return siteMaintenanceResponse(await readSiteMaintenance(db));
  } catch {
    return siteMaintenanceResponse({
      enabled: true,
      message: "网站暂时不可用，填写内容仍保留，请稍后重试。",
      estimatedRestoreAt: "稍后",
      retryAfter: 60,
    });
  }
}
