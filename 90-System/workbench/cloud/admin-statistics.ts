import { createIdentityPort, accessErrorResponse } from "./access/identity";
import { AccessError } from "./access/grants";
import type { CloudEnv } from "./handler";

// Counts only. A failed or unavailable source is null, never an invented zero.
async function section(db: D1Database, sql: string) {
  try {
    const result = await db
      .prepare(sql)
      .all<Record<string, string | number | null>>();
    if (!result.success) return null;
    return result.results;
  } catch {
    return null;
  }
}

export async function adminStatistics(request: Request, env: CloudEnv) {
  if (request.method !== "GET")
    return new Response(null, {
      status: 405,
      headers: { Allow: "GET", "Cache-Control": "private, no-store" },
    });
  try {
    if (env.STAGE2_ACCESS_ENABLED !== "true" || env.ACCOUNTS_ENABLED !== "true")
      throw new AccessError("UNAVAILABLE", 503, true);
    const identity = createIdentityPort(env);
    const principal = await identity.resolve(request);
    if (!principal) throw new AccessError("AUTH_REQUIRED", 401);
    // Platform management is granted by the existing server-side authority.
    await identity.revalidateBusiness(principal, "business:manage");
    const [accounts, materials, uploads, learning, usage, audit] =
      await Promise.all([
        section(
          env.DB,
          `SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN date(created_at/1000,'unixepoch','+08:00')=date('now','+08:00') THEN 1 ELSE 0 END),0) AS today,
        COALESCE(SUM(CASE WHEN strftime('%Y-%m',created_at/1000,'unixepoch','+08:00')=strftime('%Y-%m','now','+08:00') THEN 1 ELSE 0 END),0) AS month FROM auth_users`,
        ),
        section(
          env.DB,
          `SELECT (SELECT COUNT(*) FROM course_catalog) AS courses,
        (SELECT COUNT(*) FROM material_versions) AS versions,
        (SELECT COUNT(*) FROM material_upload_receipts WHERE committed_at IS NOT NULL AND revoked_at IS NULL) AS active_receipts`,
        ),
        section(
          env.DB,
          `SELECT state, COUNT(*) AS count FROM material_intakes GROUP BY state`,
        ),
        section(
          env.DB,
          `SELECT state, CASE WHEN json_extract(payload,'$.job.state') IN ('queued','running','validated','complete','failed','unknown','cancelled') THEN json_extract(payload,'$.job.state') WHEN json_extract(payload,'$.job.state') IS NULL THEN 'none' ELSE 'other' END AS job, COUNT(*) AS count FROM private_learning_sessions GROUP BY state, job`,
        ),
        section(
          env.DB,
          `SELECT CASE WHEN day=date('now','+08:00') THEN 'today' ELSE 'month_other' END AS period,
        purpose, state, COUNT(*) AS count FROM ai_daily_usage
        WHERE day>=strftime('%Y-%m-01','now','+08:00') AND day<=date('now','+08:00') GROUP BY period,purpose,state`,
        ),
        section(
          env.DB,
          `SELECT action, outcome, COUNT(*) AS count FROM (
        SELECT request_id,action, CASE WHEN MAX(phase='succeeded') THEN 'succeeded'
          WHEN MAX(phase='failed') THEN 'failed' WHEN MAX(phase='denied') THEN 'denied'
          ELSE 'approved' END AS outcome FROM account_admin_audit
        WHERE datetime(created_at,'+08:00')>=datetime('now','+08:00','start of month')
        AND datetime(created_at,'+08:00')<datetime('now','+08:00','start of month','+1 month')
        GROUP BY request_id,action) GROUP BY action,outcome`,
        ),
      ]);
    await identity.revalidateBusiness(principal, "business:manage");
    return Response.json(
      {
        generatedAt: new Date().toISOString(),
        accounts,
        materials,
        uploads,
        learning,
        usage,
        audit,
      },
      {
        headers: {
          "Cache-Control": "private, no-store",
          Vary: "Cookie",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  } catch (error) {
    return accessErrorResponse(error);
  }
}
