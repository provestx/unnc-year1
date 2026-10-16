import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import {
  resolveAccountIdentity,
  mutationOrigin,
  validAccountCsrf,
  tokenHash,
  type AccountEnv,
} from "../accounts";
import { readAccountAuthority } from "./grants";
import { accountLifecycleEnabled } from "./account-lifecycle";
import { uuid } from "../../lib/stage2-contracts";
import {
  ReleaseMaintenanceError,
  type ReleaseSqlCheck,
} from "../../lib/access/release-maintenance";

export const SITE_MAINTENANCE_KEY = "site:maintenance";
export const RELEASE_SMOKE_KEY = "site:release-smoke";
const smokeSchema = z
  .object({
    accountId: uuid,
    username: z.literal("release_smoke"),
    expiresAt: z.string().datetime(),
  })
  .strict();
type SmokeContext = {
  accountId: string;
  sessionHash: string;
  registration: string;
};
const currentTime =
  "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const currentSession = `s.expires_at>${currentTime}
  AND s.last_seen_at>${currentTime}-86400000 AND s.created_at<=${currentTime}
  AND s.expires_at<=s.created_at+604800000`;
function smokePermission(db: D1Database, smoke: SmokeContext) {
  return {
    sql: `EXISTS(SELECT 1 FROM task_sync_state r JOIN auth_users u ON u.id=?
      JOIN auth_sessions s ON s.user_id=u.id WHERE r.id=? AND r.payload=?
      AND julianday(json_extract(r.payload,'$.expiresAt'))>julianday('now')
      AND u.username='release_smoke' AND u.role='user'
      AND s.token_hash=? AND s.role='user' AND ${currentSession}
      ${accountLifecycleEnabled(db) ? "AND NOT EXISTS(SELECT 1 FROM account_lifecycle a WHERE a.user_id=u.id AND a.state!='active')" : ""})`,
    bindings: [
      smoke.accountId,
      RELEASE_SMOKE_KEY,
      smoke.registration,
      smoke.sessionHash,
    ],
  };
}
const stateSchema = z
  .object({
    enabled: z.boolean(),
    message: z.string().max(300),
    estimatedRestoreAt: z.string().trim().min(1).max(100).default("稍后"),
    retryAfter: z.number().int().min(1).max(86400),
  })
  .strict();
export type SiteMaintenance = z.infer<typeof stateSchema>;
const normal: SiteMaintenance = {
  enabled: false,
  message: "正在更新，请稍后重试。你的草稿仍保留在当前页面。",
  estimatedRestoreAt: "稍后",
  retryAfter: 60,
};
const configured = new WeakSet<object>();
const contexts = new AsyncLocalStorage<
  ReadonlyMap<object, boolean | SmokeContext>
>();
export const hasSiteMaintenance = (db: object) => configured.has(db);
export function bindSiteMaintenance(db: D1Database) {
  configured.add(db);
}
export async function readSiteMaintenance(
  db: D1Database,
): Promise<SiteMaintenance> {
  const row = await db
    .prepare("SELECT payload FROM task_sync_state WHERE id=?")
    .bind(SITE_MAINTENANCE_KEY)
    .first<{ payload: string }>();
  if (!row) return { ...normal };
  try {
    const parsed = stateSchema.safeParse(JSON.parse(row.payload));
    if (parsed.success) return parsed.data;
  } catch {
    // A malformed control row closes ordinary writes but cannot lock recovery
    // administrators out of the authenticated maintenance-setting route.
  }
  return { ...normal, enabled: true };
}
export async function siteMaintenanceWriteAllowed(
  db: D1Database,
): Promise<boolean> {
  if (!hasSiteMaintenance(db)) return true;
  const context = contexts.getStore()?.get(db);
  if (context === true || !(await readSiteMaintenance(db)).enabled) return true;
  if (!context) return false;
  const permission = smokePermission(db, context);
  return (
    (
      await db
        .prepare(`SELECT CASE WHEN ${permission.sql} THEN 1 ELSE 0 END allowed`)
        .bind(...permission.bindings)
        .first<{ allowed: number }>()
    )?.allowed === 1
  );
}
export async function assertSiteMaintenanceOpen(db: D1Database) {
  if (!(await siteMaintenanceWriteAllowed(db)))
    throw new ReleaseMaintenanceError("MAINTENANCE_CLOSED");
}
export function siteMaintenanceOpenChecks(
  db: D1Database,
): readonly ReleaseSqlCheck[] {
  if (!hasSiteMaintenance(db) || contexts.getStore()?.get(db) === true)
    return [];
  const context = contexts.getStore()?.get(db);
  const smoke =
    context && context !== true ? smokePermission(db, context) : null;
  return [
    {
      sql: `SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id=?) OR EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND CASE WHEN json_valid(payload) THEN json_type(payload,'$.enabled')='false' ELSE 0 END)${smoke ? " OR " + smoke.sql : ""} THEN 1 ELSE 0 END`,
      bindings: [
        SITE_MAINTENANCE_KEY,
        SITE_MAINTENANCE_KEY,
        ...(smoke?.bindings ?? []),
      ],
    },
  ];
}
const headers = {
  "Content-Type": "application/json;charset=utf-8",
  "Cache-Control": "private, no-store",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};
export function siteMaintenanceResponse(
  state: SiteMaintenance,
  html = false,
  head = false,
) {
  const escape = (text: string) =>
    text.replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c]!,
    );
  return new Response(
    head
      ? null
      : html
        ? `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>网站正在升级 · UNNC 学习工作台</title><main><h1>网站正在升级，预计${escape(state.estimatedRestoreAt)}恢复</h1><p>${escape(state.message)}</p><p>你的资料仍保留，请稍后刷新。</p><a href="/auth/login">管理员登录</a></main></html>`
        : JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: crypto.randomUUID(),
            },
          }),
    {
      status: 503,
      headers: {
        ...headers,
        "Content-Type": html
          ? "text/html;charset=utf-8"
          : headers["Content-Type"],
        "Retry-After": String(state.retryAfter),
        "X-Workbench-Maintenance": "1",
      },
    },
  );
}

// Only authenticated server state can create the maintenance exemption. It
// applies to this asynchronous request, never to client roles or a global flag.
export async function withSiteMaintenanceRequest<T>(
  request: Request,
  env: AccountEnv,
  legacyRole: (
    request: Request,
    secret: string,
  ) => Promise<"admin" | "preview" | null>,
  work: () => Promise<T>,
): Promise<T | Response> {
  if (!hasSiteMaintenance(env.DB)) return work();
  const path = new URL(request.url).pathname;
  const state = await readSiteMaintenance(env.DB);
  if (path === "/api/public/maintenance" && request.method === "GET")
    return Response.json(state, { headers });
  // An open site needs no maintenance exemption. Older account databases can
  // keep serving their normal routes without reading unneeded grant tables.
  if (!state.enabled && path !== "/api/local/v2/admin/maintenance")
    return work();
  const identity = await resolveAccountIdentity(env, request, legacyRole, {
    touchSession: false,
  });
  const authority =
    identity?.role === "user"
      ? await readAccountAuthority(env.DB, identity.id)
      : null;
  const admin =
    identity?.role === "admin" ||
    authority?.principal.role === "platform_owner" ||
    authority?.principal.role === "administrator";
  if (path === "/api/local/v2/admin/maintenance") {
    if (
      !identity ||
      (identity.role !== "admin" &&
        authority?.principal.role !== "platform_owner")
    )
      return Response.json({ error: "没有管理权限" }, { status: 403, headers });
    if (request.method === "GET") return Response.json(state, { headers });
    if (request.method !== "POST")
      return Response.json(
        { error: "请求方法不允许" },
        { status: 405, headers },
      );
    try {
      await mutationOrigin(request);
    } catch {
      return Response.json(
        { error: "请从本网站刷新页面后重试" },
        { status: 403, headers },
      );
    }
    if (!(await validAccountCsrf(request, identity)))
      return Response.json(
        { error: "请刷新页面后重试" },
        { status: 403, headers },
      );
    if (Number(request.headers.get("Content-Length") ?? 0) > 2048)
      return new Response(null, { status: 413, headers });
    const raw = await request.text();
    if (raw.length > 2048) return new Response(null, { status: 413, headers });
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return Response.json(
        { error: "维护说明格式不正确" },
        { status: 422, headers },
      );
    }
    const parsed = stateSchema.safeParse(body);
    if (!parsed.success)
      return Response.json(
        { error: "维护说明格式不正确" },
        { status: 422, headers },
      );
    const sessionHash = await tokenHash(identity.token);
    const management =
      identity.role === "admin"
        ? identity.legacy
          ? {
              sql: `NOT EXISTS(SELECT 1 FROM auth_revoked_legacy WHERE token_hash=?) AND ?>${currentTime}`,
              bindings: [
                sessionHash,
                Number(identity.token.split(".")[1]) * 1000,
              ],
            }
          : {
              sql: `EXISTS(SELECT 1 FROM auth_sessions s WHERE s.token_hash=? AND s.role='admin' AND s.user_id IS NULL AND ${currentSession})`,
              bindings: [sessionHash],
            }
        : {
            sql: `EXISTS(SELECT 1 FROM platform_owner o JOIN auth_sessions s ON s.user_id=o.user_id
              JOIN auth_users u ON u.id=o.user_id
              WHERE o.singleton=1 AND o.user_id=? AND o.revision=? AND s.token_hash=?
              AND s.role='user' AND u.role='user' AND ${currentSession})`,
            bindings: [identity.id, authority!.ownerRevision!, sessionHash],
          };
    const result = await env.DB.prepare(
      `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE ${management.sql}
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`,
    )
      .bind(
        SITE_MAINTENANCE_KEY,
        JSON.stringify(parsed.data),
        ...management.bindings,
      )
      .run();
    if (!result.success || result.meta.changes !== 1)
      return Response.json(
        { error: "管理权限已变化，请刷新后重试" },
        { status: 403, headers },
      );
    return Response.json(await readSiteMaintenance(env.DB), { headers });
  }
  let smoke: SmokeContext | undefined;
  if (
    state.enabled &&
    !admin &&
    identity?.role === "user" &&
    !identity.legacy &&
    identity.usernameNormalized === "release_smoke" &&
    /^v2\.[a-f0-9]{64}$/.test(identity.token)
  ) {
    const registered = await env.DB.prepare(
      "SELECT payload FROM task_sync_state WHERE id=?",
    )
      .bind(RELEASE_SMOKE_KEY)
      .first<{ payload: string }>();
    let candidate: unknown;
    try {
      candidate = registered ? JSON.parse(registered.payload) : null;
    } catch {
      candidate = null;
    }
    const parsed = smokeSchema.safeParse(candidate);
    if (
      parsed.success &&
      parsed.data.accountId === identity.id &&
      Date.parse(parsed.data.expiresAt) > Date.now()
    ) {
      const context = {
        accountId: identity.id,
        sessionHash: await tokenHash(identity.token),
        registration: registered!.payload,
      };
      const permission = smokePermission(env.DB, context);
      const allowed = await env.DB.prepare(
        `SELECT CASE WHEN ${permission.sql} THEN 1 ELSE 0 END allowed`,
      )
        .bind(...permission.bindings)
        .first<{ allowed: number }>();
      if (allowed?.allowed === 1) smoke = context;
    }
  }
  const authentication = path === "/auth/login" || path === "/auth/logout";
  const read = ["GET", "HEAD", "OPTIONS"].includes(request.method);
  if (
    state.enabled &&
    !admin &&
    !smoke &&
    !authentication &&
    (!read ||
      (!path.startsWith("/api/") &&
        !path.startsWith("/auth/") &&
        !/\.[a-z0-9]+$/i.test(path)))
  )
    return siteMaintenanceResponse(state, read, request.method === "HEAD");
  const next = new Map(contexts.getStore());
  next.set(env.DB, admin || smoke || false);
  return contexts.run(next, work);
}
