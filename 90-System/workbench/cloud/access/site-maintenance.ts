import { AsyncLocalStorage } from "node:async_hooks";
import { candidateOriginalProof } from "./candidate-original-proof";
import { z } from "zod";
import {
  resolveAccountIdentity,
  mutationOrigin,
  validAccountCsrf,
  tokenHash,
  type AccountEnv,
} from "../accounts";
import { readAccountAuthority } from "./grants";
import { installOwnerDispatchFence } from "../intake/dispatch-cutover";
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
    username: z.enum(["release_smoke", "provest"]),
    expiresAt: z.string().datetime(),
  })
  .strict();
type SmokeContext = {
  accountId: string;
  sessionHash: string;
  registration: string;
  candidate?: {
    runId: string;
    leaseOwner: string;
    sourceSha: string;
    versionId: string;
    operationId: string;
    intakeId?: string;
  };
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
      AND u.username=json_extract(r.payload,'$.username') AND u.role='user'
      AND (u.username='release_smoke' OR (u.username='provest' AND EXISTS(SELECT 1 FROM platform_owner o WHERE o.singleton=1 AND o.user_id=u.id)))
      AND s.token_hash=? AND s.role='user' AND ${currentSession}
      ${
        smoke.candidate
          ? `AND (EXISTS(SELECT 1 FROM task_sync_state mnt WHERE mnt.id='site:maintenance' AND json_valid(mnt.payload) AND json_extract(mnt.payload,'$.enabled')=1) OR EXISTS(SELECT 1 FROM task_sync_state p WHERE p.id='release:large-container-provision:v1' AND json_valid(p.payload) AND json_extract(p.payload,'$.phase')='activation-live-unverified' AND json_extract(p.payload,'$.sourceSha')=? AND json_extract(p.payload,'$.activationVersionId')=? AND json_extract(p.payload,'$.activationRunId')=? AND json_extract(p.payload,'$.activationOwner')=?)) AND EXISTS(SELECT 1 FROM study_writer_lease l JOIN task_sync_state e ON e.id=? JOIN task_sync_state c ON c.id=? WHERE l.id='study' AND l.owner=? AND l.expires_at>${currentTime}
        AND json_valid(e.payload) AND json_extract(e.payload,'$.runId')=? AND json_extract(e.payload,'$.leaseOwner')=? AND json_extract(e.payload,'$.candidateId')=? AND json_extract(e.payload,'$.sourceSha')=?
        AND json_valid(c.payload) AND json_extract(c.payload,'$.state')='active' AND json_extract(c.payload,'$.runId')=? AND json_extract(c.payload,'$.leaseOwner')=? AND json_extract(c.payload,'$.candidateId')=? AND json_extract(c.payload,'$.sourceSha')=? AND json_extract(c.payload,'$.accountId')=u.id AND json_extract(c.payload,'$.operationId')=?
        ${smoke.candidate.intakeId ? "AND EXISTS(SELECT 1 FROM material_large_upload_operations m WHERE m.owner_id=u.id AND m.operation_id=? AND json_valid(m.payload) AND json_extract(m.payload,'$.publishedIntakeId')=?)" : ""})`
          : ""
      }
      ${accountLifecycleEnabled(db) ? "AND NOT EXISTS(SELECT 1 FROM account_lifecycle a WHERE a.user_id=u.id AND a.state!='active')" : ""})`,
    bindings: [
      smoke.accountId,
      RELEASE_SMOKE_KEY,
      smoke.registration,
      smoke.sessionHash,
      ...(smoke.candidate
        ? [
            smoke.candidate.sourceSha,
            smoke.candidate.versionId,
            smoke.candidate.runId,
            smoke.candidate.leaseOwner,
            `scan-cutover:release-evidence:v1:${smoke.candidate.runId}`,
            `range-candidate:run:${smoke.candidate.runId}`,
            smoke.candidate.leaseOwner,
            smoke.candidate.runId,
            smoke.candidate.leaseOwner,
            smoke.candidate.versionId,
            smoke.candidate.sourceSha,
            smoke.candidate.runId,
            smoke.candidate.leaseOwner,
            smoke.candidate.versionId,
            smoke.candidate.sourceSha,
            smoke.candidate.operationId,
            ...(smoke.candidate.intakeId
              ? [smoke.candidate.operationId, smoke.candidate.intakeId]
              : []),
          ]
        : []),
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
type MaintenanceContext = {
  permission: boolean | SmokeContext;
  state: SiteMaintenance;
};
const contexts = new AsyncLocalStorage<
  ReadonlyMap<object, MaintenanceContext>
>();

export const hasSiteMaintenance = (db: object) => configured.has(db);
export function bindSiteMaintenance(db: D1Database) {
  configured.add(db);
}
export const clearSiteMaintenanceCache = (_db?: object) => {};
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
  const ctx = contexts.getStore()?.get(db);
  const context = ctx ? ctx.permission : undefined;
  const state = ctx ? ctx.state : await readSiteMaintenance(db);
  if (
    context === true ||
    (!state.enabled && !(typeof context === "object" && context?.candidate))
  )
    return true;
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
  const ctx = contexts.getStore()?.get(db);
  if (!hasSiteMaintenance(db) || ctx?.permission === true) return [];
  const context = ctx?.permission;
  const smoke =
    typeof context === "object" && context !== null
      ? smokePermission(db, context)
      : null;
  if (typeof context === "object" && context?.candidate && smoke)
    return [
      {
        sql: `SELECT CASE WHEN ${smoke.sql} THEN 1 ELSE 0 END`,
        bindings: smoke.bindings,
      },
    ];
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
        ? `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>网站正在升级 · UNNC 学习工作台</title>
  <style>
    * { box-sizing: border-box; }
    html { color-scheme: light; }
    body {
      margin: 0;
      min-height: 100vh;
      min-height: 100svh;
      display: grid;
      place-items: center;
      padding: 40px 24px;
      background: #f4f6f5;
      color: #182c30;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", Arial, sans-serif;
      font-size: 16px;
      line-height: 1.7;
    }
    main {
      width: 100%;
      max-width: 760px;
      overflow-wrap: anywhere;
      border: 1px solid #dfe5e9;
      border-top: 4px solid #173f38;
      border-radius: 20px;
      background: #fff;
      box-shadow: 0 16px 48px rgba(24, 44, 48, .06);
    }
    .content { padding: 40px 48px 32px; }
    .brand { display: flex; align-items: center; gap: 12px; color: #173f38; font-size: 15px; font-weight: 650; }
    .brand svg { flex: none; width: 40px; height: 40px; padding: 9px; border-radius: 12px; background: #e7eeeb; }
    .status { display: inline-flex; align-items: center; gap: 8px; margin: 36px 0 16px; padding: 4px 12px; border-radius: 999px; background: #e7eeeb; color: #173f38; font-size: 13px; font-weight: 600; }
    .status::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: #49766e; }
    h1 { margin: 0; font-size: clamp(26px, 4vw, 34px); line-height: 1.45; letter-spacing: -.025em; font-weight: 700; text-wrap: balance; }
    .message { margin: 24px 0 0; padding: 18px 20px; border: 1px solid #dfe5e9; border-radius: 12px; background: #f4f6f5; color: #243f43; white-space: pre-wrap; }
    .note { margin: 20px 0 0; color: #62747a; font-size: 14px; }
    footer { display: flex; justify-content: flex-end; padding: 20px 48px; border-top: 1px solid #dfe5e9; }
    a, a:visited { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 9px 18px; border: 1px solid #173f38; border-radius: 10px; background: #173f38; color: #fff; font-size: 14px; font-weight: 600; text-decoration: none; }
    a:hover { background: #31544c; }
    a:focus-visible { outline: 3px solid #49766e; outline-offset: 4px; }
    @media (max-width: 540px) {
      body { padding: 24px 16px; }
      main { border-radius: 16px; }
      .content { padding: 28px 24px; }
      .status { margin-top: 28px; }
      .message { padding: 16px; }
      footer { padding: 18px 24px; }
    }
  </style>
</head>
<body>
  <main aria-labelledby="maintenance-title">
    <div class="content">
      <div class="brand">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5.5C8.5 3.5 5 4 3 5v14c3-1.5 6-1 9 1 3-2 6-2.5 9-1V5c-2-1-5.5-1.5-9 .5Z"/><path d="M12 5.5V20"/></svg>
        <span>UNNC 学习工作台</span>
      </div>
      <p class="status">维护中</p>
      <h1 id="maintenance-title">网站正在升级，预计${escape(state.estimatedRestoreAt)}恢复</h1>
      <p class="message">${escape(state.message)}</p>
      <p class="note">你的资料仍保留，请稍后刷新。</p>
    </div>
    <footer><a href="/auth/login">管理员登录</a></footer>
  </main>
</body>
</html>`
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
  runtime?: {
    versionId?: string;
    sourceSha?: string;
    candidateRequest?: boolean;
    advanceCandidate?: (
      ownerId: string,
      intakeId: string,
    ) => Promise<readonly string[]>;
  },
): Promise<T | Response> {
  if (!hasSiteMaintenance(env.DB)) {
    if (runtime?.candidateRequest && request.method === "POST")
      return new Response(null, { status: 404, headers });
    return work();
  }
  const path = new URL(request.url).pathname;
  const state = await readSiteMaintenance(env.DB);
  if (path === "/api/public/maintenance" && request.method === "GET")
    return Response.json(state, { headers });
  let liveCandidate = false;
  if (
    !state.enabled &&
    runtime?.candidateRequest &&
    runtime.versionId &&
    runtime.sourceSha
  ) {
    const row = await env.DB.prepare(
      `SELECT 1 AS valid FROM task_sync_state p JOIN study_writer_lease l ON l.id='study' AND l.owner=json_extract(p.payload,'$.activationOwner') AND l.expires_at>${currentTime} WHERE p.id='release:large-container-provision:v1' AND json_valid(p.payload) AND json_extract(p.payload,'$.phase')='activation-live-unverified' AND json_extract(p.payload,'$.sourceSha')=? AND json_extract(p.payload,'$.activationVersionId')=? AND json_extract(p.payload,'$.activationRunId')=? AND json_extract(p.payload,'$.activationOwner')=?`,
    )
      .bind(
        runtime.sourceSha,
        runtime.versionId,
        request.headers.get("X-Range-Acceptance-Run"),
        request.headers.get("X-Range-Acceptance-Lease"),
      )
      .first<{ valid: number }>();
    liveCandidate = row?.valid === 1;
  }
  // An open site needs no maintenance exemption. Older account databases can
  // keep serving their normal routes without reading unneeded grant tables.
  if (
    !state.enabled &&
    !runtime?.candidateRequest &&
    path !== "/api/local/v2/admin/maintenance" &&
    path !== "/api/local/v2/admin/dispatch-cutover"
  ) {
    const next = new Map(contexts.getStore());
    next.set(env.DB, { permission: false, state });
    return contexts.run(next, work);
  }
  const identity = await resolveAccountIdentity(env, request, legacyRole, {
    touchSession: false,
  });
  const authority =
    identity?.role === "user"
      ? await readAccountAuthority(env.DB, identity.id)
      : null;
  const admin =
    authority?.principal.role === "platform_owner" ||
    authority?.principal.role === "administrator";
  if (
    path === "/api/local/v2/admin/maintenance" ||
    path === "/api/local/v2/admin/dispatch-cutover"
  ) {
    if (
      !identity ||
      identity.role !== "user" ||
      authority?.principal.role !== "platform_owner"
    )
      return Response.json({ error: "没有管理权限" }, { status: 403, headers });
    if (request.method === "GET" && path === "/api/local/v2/admin/maintenance")
      return Response.json(state, { headers });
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
    if (path === "/api/local/v2/admin/dispatch-cutover") {
      if (!state.enabled || !runtime?.versionId || !runtime.sourceSha)
        return Response.json(
          { error: "切换条件未就绪" },
          { status: 503, headers },
        );
      try {
        await installOwnerDispatchFence(env.DB, runtime, body, {
          id: identity.id,
          revision: authority!.ownerRevision!,
          sessionHash: await tokenHash(identity.token),
        });
        return Response.json(
          { installed: true, versionId: runtime.versionId },
          { headers },
        );
      } catch {
        return Response.json(
          { error: "切换条件未确认" },
          { status: 503, headers },
        );
      }
    }
    const parsed = stateSchema.safeParse(body);
    if (!parsed.success)
      return Response.json(
        { error: "维护说明格式不正确" },
        { status: 422, headers },
      );
    const sessionHash = await tokenHash(identity.token);
    // Legacy admin sessions (including signed cookies) have no maintenance
    // permission. Recheck the native owner and exact session inside the write.
    const management = {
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
    (state.enabled || liveCandidate) &&
    identity?.role === "user" &&
    !identity.legacy &&
    ((identity.usernameNormalized === "release_smoke" && !admin) ||
      (identity.usernameNormalized === "provest" &&
        authority?.principal.role === "platform_owner" &&
        runtime?.candidateRequest === true)) &&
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
  // Candidate writes must never fall back to normal owner permissions when
  // maintenance ends or the temporary smoke registration expires.
  if (
    runtime?.candidateRequest &&
    request.method === "POST" &&
    ((!state.enabled && !liveCandidate) || !smoke)
  )
    return new Response(null, { status: 404, headers });
  const next = new Map(contexts.getStore());
  next.set(env.DB, {
    permission: admin || smoke || false,
    state,
  });
  if (
    (state.enabled || liveCandidate) &&
    runtime?.candidateRequest &&
    path.startsWith("/api/local/v2/intake/large-") &&
    !smoke
  )
    return new Response(null, { status: 404, headers });
  // A smoke upload in maintenance must be the registered operation on the
  // exact candidate. Ordinary active-version routes cannot create the same
  // operation and later present it as candidate evidence.
  if (
    (state.enabled || liveCandidate) &&
    smoke &&
    path.startsWith("/api/local/v2/intake/large-")
  ) {
    if (!runtime?.candidateRequest || !runtime.versionId || !runtime.sourceSha)
      return new Response(null, { status: 404, headers });
    try {
      const runId = request.headers.get("X-Range-Acceptance-Run") ?? "";
      const leaseOwner = request.headers.get("X-Range-Acceptance-Lease") ?? "";
      let operation: unknown;
      if (request.method === "GET" && path.endsWith("/large-status"))
        operation = new URL(request.url).searchParams.get("operationId");
      else if (request.method === "POST" && path.endsWith("/large-part"))
        operation = request.headers.get("X-Upload-Operation");
      else if (
        request.method === "POST" &&
        ["/large-start", "/large-finish", "/large-publish"].some((suffix) =>
          path.endsWith(suffix),
        )
      ) {
        const reader = request.clone().body?.getReader();
        if (!reader) throw new Error("body");
        const chunks: ArrayBuffer[] = [];
        let length = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            length += part.value.byteLength;
            if (length > 2048) {
              void reader.cancel();
              throw new Error("size");
            }
            chunks.push(Uint8Array.from(part.value).buffer);
          }
        } finally {
          reader.releaseLock();
        }
        const body = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await new Blob(chunks).arrayBuffer(),
          ),
        );
        operation = body?.operationId;
      } else throw new Error("method");
      const input = z
        .object({
          runId: z.string().regex(/^[1-9][0-9]*$/),
          leaseOwner: z.string().regex(/^[a-zA-Z0-9_:.-]{1,120}$/),
          operationId: uuid,
        })
        .strict()
        .parse({ runId, leaseOwner, operationId: operation });
      next.set(env.DB, {
        state,
        permission: {
          ...smoke,
          candidate: {
            ...input,
            versionId: runtime.versionId,
            sourceSha: runtime.sourceSha,
          },
        },
      });
      return await contexts.run(next, async () => {
        await assertSiteMaintenanceOpen(env.DB);
        return work();
      });
    } catch {
      return Response.json(
        { error: "验收任务未确认" },
        { status: 503, headers },
      );
    }
  }
  if (
    path === "/api/local/v2/materials/original" &&
    runtime?.candidateRequest
  ) {
    if (
      (!state.enabled && !liveCandidate) ||
      !smoke ||
      !identity ||
      !runtime.versionId ||
      !runtime.sourceSha ||
      request.method !== "GET"
    )
      return new Response(null, { status: 404, headers });
    try {
      const runId = z
        .string()
        .regex(/^[1-9][0-9]*$/)
        .parse(request.headers.get("X-Range-Acceptance-Run"));
      const leaseOwner = z
        .string()
        .regex(/^[a-zA-Z0-9_:.-]{1,120}$/)
        .parse(request.headers.get("X-Range-Acceptance-Lease"));
      const operationId = uuid.parse(
        request.headers.get("X-Range-Acceptance-Operation"),
      );
      const originalId = uuid.parse(
        new URL(request.url).searchParams.get("originalId"),
      );
      const candidate = {
        runId,
        leaseOwner,
        operationId,
        versionId: runtime.versionId,
        sourceSha: runtime.sourceSha,
      };
      const permission = smokePermission(env.DB, { ...smoke, candidate });
      const metadata = await env.DB.prepare(
        `SELECT i.intake_id, json_extract(i.payload,'$.status.receipt.materialVersionId') material_version_id,
        json_extract(i.payload,'$.status.receipt.serverSha256') digest FROM material_large_upload_operations m
        JOIN material_intakes i ON i.owner_id=m.owner_id AND i.intake_id=json_extract(m.payload,'$.publishedIntakeId')
        WHERE ${permission.sql} AND m.owner_id=? AND m.operation_id=? AND json_valid(m.payload) AND i.state='committed' AND json_valid(i.payload)
        AND json_extract(i.payload,'$.autoProcess.uploadOperationId')=m.operation_id AND json_extract(i.payload,'$.status.receipt.originalId')=?
        AND json_extract(i.payload,'$.status.receipt.byteLength')=90000000`,
      )
        .bind(...permission.bindings, smoke.accountId, operationId, originalId)
        .first<{
          intake_id: string;
          material_version_id: string;
          digest: string;
        }>();
      if (
        !metadata ||
        !uuid.safeParse(metadata.intake_id).success ||
        !uuid.safeParse(metadata.material_version_id).success ||
        !/^[a-f0-9]{64}$/.test(metadata.digest)
      )
        throw Error("original");
      next.set(env.DB, {
        state,
        permission: {
          ...smoke,
          candidate: { ...candidate, intakeId: metadata.intake_id },
        },
      });
      const response = await contexts.run(next, async () => {
        await assertSiteMaintenanceOpen(env.DB);
        return work();
      });
      if (!(response instanceof Response)) throw Error("response");
      const payload = JSON.stringify({
        sourceSha: runtime.sourceSha,
        candidateId: runtime.versionId,
        runId,
        leaseOwner,
        accountId: smoke.accountId,
        operationId,
        intakeId: metadata.intake_id,
        materialVersionId: metadata.material_version_id,
        originalId,
        originalSha256: metadata.digest,
        byteLength: 90000000,
      });
      const key = `range-candidate:original-proof:${runId}`;
      return candidateOriginalProof(
        response,
        { byteLength: 90000000, sha256: metadata.digest },
        async () => {
          try {
            await env.DB.prepare(
              `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE ${permission.sql} ON CONFLICT(id) DO NOTHING`,
            )
              .bind(key, payload, ...permission.bindings)
              .run();
          } catch {
            /* Read back the exact proof after an uncertain response. */
          }
          const row = await env.DB.prepare(
            "SELECT payload FROM task_sync_state WHERE id=?",
          )
            .bind(key)
            .first<{ payload: string }>();
          if (row?.payload !== payload) throw Error("proof");
        },
      );
    } catch {
      return Response.json(
        { error: "验收原件未确认" },
        { status: 503, headers },
      );
    }
  }
  if (path === "/api/local/v2/intake/candidate-receipt") {
    if (
      (!state.enabled && !liveCandidate) ||
      !smoke ||
      !identity ||
      !runtime?.candidateRequest ||
      !runtime.versionId ||
      !runtime.sourceSha ||
      request.method !== "POST"
    )
      return new Response(null, { status: 404, headers });
    try {
      await mutationOrigin(request);
      if (!(await validAccountCsrf(request, identity))) throw new Error("csrf");
      const reader = request.body?.getReader();
      if (!reader || Number(request.headers.get("Content-Length") ?? 0) > 2048)
        throw new Error("body");
      const chunks: ArrayBuffer[] = [];
      let length = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          length += part.value.byteLength;
          if (length > 2048) {
            await reader.cancel();
            throw new Error("size");
          }
          chunks.push(Uint8Array.from(part.value).buffer);
        }
      } finally {
        reader.releaseLock();
      }
      const input = z
        .object({
          runId: z.string().regex(/^[1-9][0-9]*$/),
          leaseOwner: z.string().regex(/^[a-zA-Z0-9_:.-]{1,120}$/),
          operationId: uuid,
          intakeId: uuid,
          materialVersionId: uuid,
          originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
          uploadBytes: z.literal(90_000_000),
          archived: z.literal(true),
          retrieved: z.literal(true),
        })
        .strict()
        .parse(
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              await new Blob(chunks).arrayBuffer(),
            ),
          ),
        );
      const candidate = {
        runId: input.runId,
        leaseOwner: input.leaseOwner,
        operationId: input.operationId,
        intakeId: input.intakeId,
        sourceSha: runtime.sourceSha,
        versionId: runtime.versionId,
      };
      const permission = smokePermission(env.DB, { ...smoke, candidate });
      const key = `range-candidate:receipt:${input.runId}`;
      const payload = JSON.stringify({
        ...input,
        sourceSha: runtime.sourceSha,
        candidateId: runtime.versionId,
        accountId: smoke.accountId,
      });
      // The existing mutation-time permission predicate binds the actual Worker,
      // active operation, session, lease, maintenance and immutable evidence.
      // The receipt only records metadata; the publisher independently completes
      // the operation after reading back the committed intake and original.
      try {
        await env.DB.prepare(
          `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE ${permission.sql}
          AND EXISTS(SELECT 1 FROM material_large_upload_operations m JOIN material_intakes i ON i.owner_id=m.owner_id AND i.intake_id=json_extract(m.payload,'$.publishedIntakeId')
          WHERE m.owner_id=? AND m.operation_id=? AND json_valid(m.payload) AND i.intake_id=? AND i.state='committed' AND json_valid(i.payload)
          AND json_extract(i.payload,'$.autoProcess.uploadOperationId')=m.operation_id AND json_extract(i.payload,'$.status.receipt.materialVersionId')=?
          AND json_extract(i.payload,'$.status.receipt.serverSha256')=? AND json_extract(i.payload,'$.status.receipt.byteLength')=90000000)
          AND EXISTS(SELECT 1 FROM task_sync_state p WHERE p.id=? AND json_valid(p.payload)
            AND json_extract(p.payload,'$.sourceSha')=? AND json_extract(p.payload,'$.candidateId')=?
            AND json_extract(p.payload,'$.runId')=? AND json_extract(p.payload,'$.leaseOwner')=?
            AND json_extract(p.payload,'$.accountId')=? AND json_extract(p.payload,'$.operationId')=?
            AND json_extract(p.payload,'$.intakeId')=? AND json_extract(p.payload,'$.materialVersionId')=?
            AND json_extract(p.payload,'$.originalSha256')=? AND json_extract(p.payload,'$.byteLength')=90000000)
          ON CONFLICT(id) DO NOTHING`,
        )
          .bind(
            key,
            payload,
            ...permission.bindings,
            smoke.accountId,
            input.operationId,
            input.intakeId,
            input.materialVersionId,
            input.originalSha256,
            `range-candidate:original-proof:${input.runId}`,
            runtime.sourceSha,
            runtime.versionId,
            input.runId,
            input.leaseOwner,
            smoke.accountId,
            input.operationId,
            input.intakeId,
            input.materialVersionId,
            input.originalSha256,
          )
          .run();
      } catch {
        /* Resolve unknown result by exact readback, never reinsert. */
      }
      const row = await env.DB.prepare(
        "SELECT payload FROM task_sync_state WHERE id=?",
      )
        .bind(key)
        .first<{ payload: string }>();
      if (row?.payload !== payload) throw new Error("receipt");
      return Response.json({ recorded: true }, { headers });
    } catch {
      return Response.json(
        { error: "验收回执未确认" },
        { status: 503, headers },
      );
    }
  }
  if (path === "/api/local/v2/intake/candidate-advance") {
    if (
      (!state.enabled && !liveCandidate) ||
      !smoke ||
      !identity ||
      !runtime?.candidateRequest ||
      !runtime.advanceCandidate ||
      request.method !== "POST"
    )
      return new Response(null, { status: 404, headers });
    try {
      await mutationOrigin(request);
      if (!(await validAccountCsrf(request, identity))) throw new Error("csrf");
      if (Number(request.headers.get("Content-Length") ?? 0) > 2048)
        throw new Error("size");
      const reader = request.body?.getReader();
      if (!reader) throw new Error("body");
      const chunks: ArrayBuffer[] = [];
      let length = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          length += part.value.byteLength;
          if (length > 2048) {
            await reader.cancel();
            throw new Error("size");
          }
          chunks.push(Uint8Array.from(part.value).buffer);
        }
      } finally {
        reader.releaseLock();
      }
      const input = z
        .object({
          intakeId: uuid,
          operationId: uuid,
          runId: z.string().regex(/^[1-9][0-9]*$/),
          leaseOwner: z.string().regex(/^[a-zA-Z0-9_:.-]{1,120}$/),
        })
        .strict()
        .parse(
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              await new Blob(chunks).arrayBuffer(),
            ),
          ),
        );
      if (!runtime.versionId || !runtime.sourceSha) throw new Error("version");
      next.set(env.DB, {
        state,
        permission: {
          ...smoke,
          candidate: {
            ...input,
            sourceSha: runtime.sourceSha,
            versionId: runtime.versionId,
          },
        },
      });
      const completed = await contexts.run(next, async () => {
        await assertSiteMaintenanceOpen(env.DB);
        return runtime.advanceCandidate!(smoke!.accountId, input.intakeId);
      });
      return Response.json(
        {
          intakeId: input.intakeId,
          processed: completed.includes(input.intakeId),
        },
        { headers },
      );
    } catch {
      return Response.json(
        { error: "验收任务未确认" },
        { status: 503, headers },
      );
    }
  }
  return contexts.run(next, work);
}
