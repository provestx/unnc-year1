import { conditionalPrivateJson } from "./conditional-private-json";
import { revalidatedPrivatePdf } from "./private-file-cache";
import {
  projectSnapshot,
  projectReview,
} from "../lib/learning/retired-projection.mjs";
import { taskTiming, weekWindow } from "../lib/beijing-time.mjs";
import type { Data, Review, ReviewItem, Session } from "../lib/workbench-types";
import type { GraderEnv } from "./grader";
import { effectiveSubquestions } from "../lib/recall.mjs";
import { loadFollowups } from "./followups";
import type { RoutineFireNamespace } from "./routine-fire";
import {
  overlaySiteTasks,
  saveSiteTask,
  SiteTaskConflict,
  SiteTaskUnavailable,
  type SiteTaskScope,
} from "./site-tasks";
import { archiveCapability } from "./archives";
import { historyApi } from "../lib/history.mjs";
import { isPublicPage, isPublicStaticAsset } from "../lib/app-routes.mjs";
import { readLocation, locationHref } from "../lib/workbench-state.mjs";
import { archiveReadWarning } from "../lib/archive-schema.mjs";
import { reviewMayOverlay, sessionSummary } from "../lib/review-ledger.mjs";
import {
  accountMode,
  accountAuth,
  userRequest,
  safeShell,
  accountJson,
  csrfToken,
  emptyAccountData,
  hasNativeAccountPolicy,
  type Identity,
} from "./accounts";
import { localEmailMock, localEmailPreviewEnabled } from "./local-email-mock";
import { hasEmailInvitationSchema } from "./email-sender";
import {
  findOwnTask,
  readOwnTaskDetail,
  TaskDetailInputError,
} from "./task-details";
import { stage2PublicRequest, stage2Runtime } from "./stage2-runtime";
import { accessErrorResponse } from "./access/identity";
import { AccessError } from "./access/grants";
import { withInflightReadScope } from "./access/inflight-read";
import { bytesHash } from "../lib/intake/primitives";
import {
  hasSiteMaintenance,
  readSiteMaintenance,
  siteMaintenanceResponse,
} from "./access/site-maintenance";
import { ReleaseMaintenanceError } from "../lib/access/release-maintenance";
import { modelProviderName } from "../lib/model-provider";
import {
  assertMaintenanceOpen,
  hasReleaseMaintenance,
  maintenanceSnapshot,
  withMaintenanceEpoch,
} from "./access/release-maintenance";
export type CloudEnv = GraderEnv & {
  DB: D1Database;
  MODEL_PROVIDER?: string;
  ASSETS: Fetcher;
  ACCOUNTS_ENABLED?: string;
  REGISTRATION_PASSWORD_HASH?: string;
  ACCOUNT_PREVIEW?: string;
  EMAIL_VERIFICATION_PREVIEW?: string;
  EMAIL_CODE_SECRET?: string;
  EMAIL_VERIFICATION_ENABLED?: string;
  EMAIL_FROM?: string;
  EMAIL?: {
    send(message: {
      from: string;
      to: string;
      subject: string;
      text: string;
    }): Promise<unknown>;
  };
  ACCOUNT_PREVIEW_HTTP_ORIGIN?: string;
  LOGIN_PASSWORD_HASH?: string;
  PREVIEW_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
  ROUTINE_FIRE?: RoutineFireNamespace;
  STAGE2_ACCESS_ENABLED?: string;
  STAGE2_MAINTENANCE_ENABLED?: string;
};
// Legacy signatures remain accepted only by their existing recovery/read scopes.
// Academic writes use native account v2 services.
export type SessionRole = "admin" | "preview";
// Current admin/preview access retains its historical workspace. The storage
// service receives an explicit server scope rather than a client identity.
const adminTaskScope: SiteTaskScope = {
  ownerId: "legacy:admin",
  source: "legacy-admin",
};
// preview 不能读取的个人作答与报告类资料：原始回答、回忆状态表、错题、报告、Notion 同步摘要、作业反馈和草稿。
const PREVIEW_HIDDEN =
  /recall-answers|recall-tracker|mistakes|report|notion-inbox|(^|\/)feedback\/|(^|\/)(week\d+-)?draft-/i;
export const previewHidden = (path: string) => PREVIEW_HIDDEN.test(path);
type Asset = { url: string; type: string; version?: string; size?: number };
type Snapshot = Data & {
  fileAssets: Record<string, Asset>;
  previewAssets?: Record<string, Asset>;
  reviewCoverage?: Record<
    string,
    { questionIds: string[]; recordedAt: string }
  >;
  formalEvents?: Record<string, string>;
  weekRanges?: { week: string; start: string; end: string }[];
};
class ReadUnavailable extends Error {}
const encoder = new TextEncoder();
const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
export async function digest(value: string) {
  return bytesHash(encoder.encode(value));
}
async function key(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
export async function sessionToken(
  secret: string,
  role: SessionRole = "admin",
  expires = Math.floor(Date.now() / 1000) + 604800,
) {
  const payload = role + "." + expires;
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      await key(secret),
      encoder.encode(payload),
    ),
  );
  return (
    payload +
    "." +
    [...signature].map((x) => x.toString(16).padStart(2, "0")).join("")
  );
}
// 旧版只签发给唯一 admin 的 personal 会话在签名有效时视为 admin；未知角色、过期或签名不符一律拒绝。
export async function sessionRole(
  request: Request,
  secret: string,
): Promise<SessionRole | null> {
  const cookie =
      request.headers
        .get("Cookie")
        ?.match(/(?:^|;\s*)__Host-workbench=([^;]+)/)?.[1] || "",
    parts = cookie.split(".");
  if (
    parts.length !== 3 ||
    !["admin", "preview", "personal"].includes(parts[0]) ||
    !/^\d+$/.test(parts[1]) ||
    Number(parts[1]) <= Date.now() / 1000 ||
    !/^[a-f0-9]{64}$/.test(parts[2])
  )
    return null;
  const signature = Uint8Array.from(parts[2].match(/../g)!, (h) =>
    parseInt(h, 16),
  );
  if (
    !(await crypto.subtle.verify(
      "HMAC",
      await key(secret),
      signature,
      encoder.encode(parts.slice(0, 2).join(".")),
    ))
  )
    return null;
  return parts[0] === "preview" ? "preview" : "admin";
}
export async function authenticated(request: Request, secret: string) {
  return (await sessionRole(request, secret)) !== null;
}
export function loginDestination(value: unknown, origin: string) {
  if (
    typeof value !== "string" ||
    value.length > 2400 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\\\x00-\x1f]/.test(value)
  )
    return "/";
  try {
    const target = new URL(value, origin);
    if (
      target.origin !== origin ||
      !/^\/(?:tasks(?:\/[A-Za-z0-9_-]{1,120})?|processing|courses(?:\/monitor)?|practice(?:\/(?:recall|mastery|drill|reports\/[A-Za-z0-9_-]{1,120}))?|history(?:\/course\/[A-Z0-9]{1,16})?|sync)?\/?$/.test(
        target.pathname,
      )
    )
      return "/";
    return locationHref(readLocation(target.search, target.pathname));
  } catch {
    return "/";
  }
}
const escapeAttribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
function loginPage(returnTo = "/") {
  return new Response(
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录 · SaliStudy</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px system-ui;background:#f4f6f5;color:#203b35}main{background:white;padding:40px;max-width:360px;width:calc(100% - 100px);border:1px solid #e1e7e4;border-radius:20px}small{letter-spacing:2px;color:#70837c}h1{font-size:28px}p{line-height:1.7;color:#66766f}label{display:block;margin:24px 0 8px}input,button{width:100%;box-sizing:border-box;padding:13px;border-radius:8px;font:inherit}input{border:1px solid #cfd9d3}button{margin-top:18px;border:0;background:#203b35;color:white;cursor:pointer}a{color:#203b35}</style><main><small>SaliStudy · PERSONAL WORKSPACE</small><h1>登录学习工作台</h1><p>你的课程资料和练习记录，登录后查看。</p><form method="post" action="/auth/login"><input type="hidden" name="returnTo" value="${escapeAttribute(returnTo)}"><label for="username">用户名</label><input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="64"><label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="200"><button>进入工作台</button></form></main></html>`,
    {
      headers: {
        "Content-Type": "text/html;charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );
}
type ReviewRow = {
  session_id: string;
  status: Review["status"];
  started_at: string | null;
  graded_at: string | null;
  imported_at: string | null;
  model: string | null;
  result: string | null;
  error: string | null;
};
const reviewFromRow = (r: ReviewRow): Review => {
  const items = r.result ? JSON.parse(r.result).items : [];
  if (!Array.isArray(items))
    throw new ReadUnavailable("批改记录格式异常，请稍后重试或交给学习助手检查");
  return {
    status: r.status,
    startedAt: r.started_at,
    gradedAt: r.graded_at,
    importedAt: r.imported_at,
    model: r.model,
    error: r.error,
    items: projectReview({ items }).items,
    effectiveAnswers: r.result
      ? items.filter((i: ReviewItem) => i.verdict !== null && !!i.verdict)
          .length
      : undefined,
  };
};
async function reviewRows(env: CloudEnv, data?: Snapshot) {
  try {
    // Exclude results whose every scored question is already present in this
    // exact Git ledger; keep unknown/partial legacy coverage conservatively.
    const result = await env.DB.prepare(
      `SELECT r.* FROM cloud_reviews r JOIN cloud_sessions s ON s.id=r.session_id
   WHERE s.owner IN ('admin','personal') AND r.status='graded' AND EXISTS(
    SELECT 1 FROM json_each(CASE WHEN json_valid(r.result) THEN r.result ELSE '{}' END,'$.items') ri
    WHERE ri.type='object' AND json_extract(ri.value,'$.verdict') IS NOT NULL AND COALESCE(json_extract(ri.value,'$.guidedPractice'),0)=0
    AND NOT EXISTS(SELECT 1 FROM json_each(?) covered,json_each(covered.value,'$.questionIds') qi
     WHERE covered.key=r.session_id AND qi.value=json_extract(ri.value,'$.id'))
   )`,
    )
      .bind(JSON.stringify(data?.reviewCoverage || {}))
      .all<ReviewRow>();
    if (result.success !== true || !Array.isArray(result.results)) throw 0;
    return result.results;
  } catch {
    throw new ReadUnavailable(
      "练习批改状态暂时无法读取，请稍后重试；已显示的状态保留",
    );
  }
}
// 快照导入后才批改的轮次尚未写回学习目录，先把批改证据和下次题干叠加到快照上。
function applyReviews(data: Snapshot, rows: ReviewRow[]) {
  const byId = new Map(data.questions.map((q) => [q.id, q]));
  for (const r of rows
    .filter((r) => r.status === "graded" && r.result && r.graded_at)
    .sort(
      (a, b) =>
        Date.parse(a.graded_at!) - Date.parse(b.graded_at!) ||
        a.session_id.localeCompare(b.session_id),
    )) {
    for (const i of reviewFromRow(r).items) {
      const q = byId.get(i.id);
      if (q && reviewMayOverlay(data, r, i, q)) {
        if (i.last) q.last = i.last;
        if (i.next) q.next = i.next;
        if (i.nextStem) {
          q.question = i.nextStem;
          q.revisedQuestion = i.nextStem;
        }
        q.drillEvidence = {
          verdict: i.verdict!,
          gaps: i.gaps,
          misconceptions: i.misconceptions,
          basis: i.basis,
        };
        q.revisionBasis = i.correctionNote || i.basis || "";
        q.drillQuestions = effectiveSubquestions(i);
        q.drillReason = q.drillQuestions?.length
          ? ""
          : i.verdict === "正确"
            ? "最近一次已答对"
            : "需要生成精细小问";
      }
    }
  }
}
async function snapshot(env: CloudEnv): Promise<Snapshot> {
  try {
    const row = await env.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id=?",
    )
      .bind("personal")
      .first<{ payload: string }>();
    if (!row) throw new Error("missing");
    return projectSnapshot(JSON.parse(row.payload));
  } catch {
    throw new ReadUnavailable("云端资料暂时无法读取，请稍后重试");
  }
}
async function recentSessions(env: CloudEnv, course = "", limit = 100) {
  const capability = await archiveCapability(env.DB),
    ready = capability.state === "ready";
  const safe = "CASE WHEN json_valid(s.payload) THEN s.payload ELSE '{}' END";
  const item = `json_object('id',json_extract(i.value,'$.id'),'course',json_extract(i.value,'$.course'),'week',json_extract(i.value,'$.week'),'question',json_extract(i.value,'$.question'),'state',json_extract(i.value,'$.state'),'answer',CASE WHEN json_extract(i.value,'$.state')='answered' AND trim(COALESCE(json_extract(i.value,'$.answer'),''))!='' THEN '[answered]' ELSE '' END,'subIndex',json_extract(i.value,'$.subIndex'),'subTotal',json_extract(i.value,'$.subTotal'))`;
  const result = await env.DB.prepare(
    `SELECT s.id,s.created_at,s.updated_at,s.status,
  json_object('label',json_extract(${safe},'$.label'),'mode',json_extract(${safe},'$.mode'),'index',json_extract(${safe},'$.index'),'items',json((SELECT json_group_array(${item}) FROM json_each(${safe},'$.items') i WHERE i.type='object'))) payload,
  ${ready ? "a.version" : "''"} archive_version,r.status review_status,r.started_at,r.graded_at,r.imported_at,r.model,r.error
  FROM cloud_sessions s LEFT JOIN cloud_reviews r ON r.session_id=s.id ${ready ? "LEFT JOIN practice_archives a ON a.session_id=s.id" : ""}
  WHERE s.owner IN ('admin','personal') ${ready ? "AND (a.session_id IS NULL OR a.restored_at IS NOT NULL)" : ""}
  ${course ? `AND EXISTS(SELECT 1 FROM json_each(${safe},'$.items') ci WHERE ci.type='object' AND json_extract(ci.value,'$.course')=?)` : ""}
  ORDER BY s.updated_at DESC,s.id DESC LIMIT ?`,
  )
    .bind(...(course ? [course] : []), limit)
    .all<
      ReviewRow & {
        id: string;
        payload: string;
        status: string;
        created_at: string;
        updated_at: string;
        archive_version: string;
        review_status: Review["status"] | null;
      }
    >();
  if (result.success !== true || !Array.isArray(result.results))
    throw new ReadUnavailable(
      "练习列表暂时无法读取，请稍后重试；已显示的记录保留",
    );
  const sessions = result.results.map((row) => {
    const payload = JSON.parse(row.payload),
      review = row.review_status
        ? reviewFromRow({ ...row, status: row.review_status, result: null })
        : null;
    return sessionSummary(payload, row, review) as Session;
  });
  return {
    sessions,
    archiveCapability: capability,
    readWarnings: archiveReadWarning(capability),
  };
}
async function cloudData(
  env: CloudEnv,
  role: SessionRole,
  identity?: Identity,
) {
  const now = new Date();
  const { today, end } = weekWindow(now);

  const [data, recent, syncState, followupRows] = await Promise.all([
    snapshot(env),
    role === "admin"
      ? recentSessions(env)
      : archiveCapability(env.DB).then((capability) => ({
          sessions: [],
          archiveCapability: capability,
          readWarnings: archiveReadWarning(capability),
        })),
    cloudSync(env),
    env.DB.prepare(
      "SELECT basis_key,questions FROM recall_followups WHERE status=?",
    )
      .bind("ready")
      .all<{ basis_key: string; questions: string }>()
      .then(
        (r) => r.results,
        () => [],
      ),
  ]);

  data.today = today;
  data.end = end;
  data.week =
    data.weekRanges?.find((w) => w.start <= today && w.end >= today)?.week ||
    "未登记";
  data.readAt = now.toISOString();
  data.storageMode = "cloud";
  data.project = "云端资料库";

  const [reviews] = await Promise.all([
    reviewRows(env, data),
    overlaySiteTasks(env, data, adminTaskScope),
  ]);

  applyReviews(data, reviews);
  await loadFollowups(env, data.questions, followupRows);
  data.questions.forEach((q) => (q.due = q.active && q.next <= today));
  data.courses.forEach(
    (c) =>
      (c.due = data.questions.filter((q) => q.course === c.id && q.due).length),
  );
  data.tasks.forEach((t) =>
    Object.assign(t, taskTiming(t, { today, end }, now)),
  );
  data.sessions = recent.sessions;
  data.readWarnings = recent.readWarnings;
  data.sync.liveConfigured = false;
  data.cloudSync = syncState;
  data.userRole = role;
  if (identity) data.account = { id: identity.id, username: identity.username };
  if (role !== "admin") {
    // preview 看到 admin 现有复习日期、题干和任务勾选，但看不到练习记录、批改依据、报告类资料和同步会话链接。
    data.sessions = [];
    data.project = "云端资料库 · 预览";
    data.questions.forEach((q) => {
      q.drillEvidence = null;
      q.revisionBasis = null;
    });
    data.courses.forEach((c) => {
      c.files = c.files
        .filter((f) => !!data.previewAssets?.[f.path])
        .map((f) => ({
          ...f,
          size: data.previewAssets?.[f.path].size ?? f.size,
        }));
    });
    data.feedback = [];
    delete data.taskSync;
    data.sync.liveConfigured = false;
    data.tasks.forEach((t) => {
      delete t.conflict;
      delete t.syncError;
      delete t.operationId;
      delete t.conflictVersion;
    });
    if (data.cloudSync) data.cloudSync = { ...data.cloudSync, url: null };
  }
  const {
    fileAssets,
    previewAssets,
    reviewCoverage,
    formalEvents,
    weekRanges,
    ...publicData
  } = data;
  void fileAssets;
  void previewAssets;
  void reviewCoverage;
  void formalEvents;
  void weekRanges;
  return publicData;
}
async function taskData(env: CloudEnv, role: SessionRole) {
  const data = await snapshot(env),
    now = new Date(),
    { today, end } = weekWindow(now);
  data.today = today;
  data.end = end;
  data.readAt = now.toISOString();
  await overlaySiteTasks(env, data, adminTaskScope);
  for (const task of data.tasks)
    Object.assign(task, taskTiming(task, { today, end }, now));
  data.sync.liveConfigured = false;
  if (role !== "admin") {
    delete data.taskSync;
    data.sync.liveConfigured = false;
    for (const task of data.tasks) {
      delete task.conflict;
      delete task.syncError;
      delete task.operationId;
      delete task.conflictVersion;
    }
  }
  return {
    tasks: data.tasks,
    taskSync: data.taskSync,
    sync: data.sync,
    readAt: data.readAt,
  };
}
async function requestBody(request: Request) {
  if (Number(request.headers.get("Content-Length")) > 160000)
    throw new Error("回答过长");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("缺少回答");
  let count = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    count += value.byteLength;
    if (count > 160000) {
      await reader.cancel();
      throw new Error("回答过长");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(count);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

// finished_at 由云端同步结束时写入（npm run pull-reviews -- --sync-done），22:30 定时运行也会写。
async function cloudSync(env: CloudEnv) {
  try {
    const r = await env.DB.prepare(
      "SELECT fired_at,session_url,finished_at FROM cloud_sync WHERE id=?",
    )
      .bind("routine")
      .first<{
        fired_at: string;
        session_url: string | null;
        finished_at: string | null;
      }>();
    return r
      ? { firedAt: r.fired_at, url: r.session_url, finishedAt: r.finished_at }
      : null;
  } catch {
    throw new ReadUnavailable("同步状态暂时无法读取，请稍后重试");
  }
}
const retiredPreviewWrites = new Set([
  "/api/local/preview/grade",
  "/api/local/preview/drill-answer",
]);
const retiredLegacyWrites = new Set([
  "/api/local/sessions",
  "/api/local/sessions/grade",
  "/api/local/sessions/drill-answer",
  "/api/local/sessions/import",
  "/api/local/questions/split",
  "/api/local/history/archive",
  "/api/local/sync",
  ...retiredPreviewWrites,
]);
function retiredLegacyWrite(path: string) {
  return json(
    {
      error:
        "这项旧版交互已退役。已有作答和反馈仍可只读查看，请从当前学习页面继续。",
      code: "LEGACY_FEATURE_RETIRED",
      destination: path.startsWith("/api/local/history/")
        ? "/history"
        : "/practice/recall",
    },
    410,
  );
}

export async function cloudRequest(
  request: Request,
  env: CloudEnv,
  waitUntil?: (work: Promise<unknown>) => void,
): Promise<Response | null> {
  return withInflightReadScope(() =>
    cloudRequestTimed(request, env, waitUntil),
  );
}

async function cloudRequestTimed(
  request: Request,
  env: CloudEnv,
  waitUntil?: (work: Promise<unknown>) => void,
): Promise<Response | null> {
  if (
    request.method !== "GET" ||
    new URL(request.url).pathname !== "/api/local/data"
  )
    return cloudRequestUntimed(request, env, waitUntil);
  const started = performance.now();
  const response = await cloudRequestUntimed(request, env, waitUntil);
  try {
    const elapsed = performance.now() - started;
    if (response && Number.isFinite(elapsed))
      response.headers.set(
        "Server-Timing",
        `handler;dur=${Math.round(Math.min(86_400_000, Math.max(0, elapsed)) * 1000) / 1000}`,
      );
  } catch {
    // An immutable response must keep its original result and headers.
  }
  return response;
}

async function cloudRequestUntimed(
  request: Request,
  env: CloudEnv,
  waitUntil?: (work: Promise<unknown>) => void,
): Promise<Response | null> {
  if (localEmailPreviewEnabled(env) && !localEmailMock(env, request))
    return accountJson({ error: "功能不可用" }, 404);
  try {
    if (!hasReleaseMaintenance(env.DB))
      return await cloudRequestInMaintenanceEpoch(request, env, waitUntil);
    return await withMaintenanceEpoch(env.DB, async () => {
      if (hasReleaseMaintenance(env.DB)) {
        const path = new URL(request.url).pathname;
        const readOnlyStatus =
          request.method === "GET" &&
          ["/auth/me", "/api/local/v2/me"].includes(path);
        const shell =
          ["GET", "HEAD"].includes(request.method) && safeShell(path);
        if (!readOnlyStatus && !shell) await assertMaintenanceOpen(env.DB);
        // A closed maintenance shell does not mint a login form, renew a
        // session or enter the legacy handler's body/model/write routes.
        if (shell && (await maintenanceSnapshot(env.DB)).state === "closed") {
          if (/\.(js|css|woff2?|ttf|ico|png|svg)$/.test(path)) return null;
          return new Response(
            request.method === "HEAD"
              ? null
              : '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>系统维护中</title><main><h1>系统维护中</h1><p>请稍后重试。你的资料仍保留。</p></main></html>',
            {
              status: 503,
              headers: {
                "Content-Type": "text/html;charset=utf-8",
                "Cache-Control": "private, no-store",
                Vary: "Cookie",
                "X-Content-Type-Options": "nosniff",
              },
            },
          );
        }
      }
      return cloudRequestInMaintenanceEpoch(request, env, waitUntil);
    });
  } catch (error) {
    if (error instanceof ReleaseMaintenanceError) {
      if (hasSiteMaintenance(env.DB)) {
        const state = await readSiteMaintenance(env.DB).catch(() => null);
        if (state?.enabled) return siteMaintenanceResponse(state);
      } else if (hasReleaseMaintenance(env.DB)) {
        const state = await maintenanceSnapshot(env.DB).catch(() => null);
        if (state?.state === "closed") {
          const response = accountJson(
            { error: "系统维护中，请稍后重试" },
            503,
          );
          response.headers.set("Retry-After", "60");
          response.headers.set("X-Workbench-Maintenance", "1");
          return response;
        }
      }
    }
    if (new URL(request.url).pathname.startsWith("/api/local/v2/"))
      return accessErrorResponse(new AccessError("UNAVAILABLE", 503, true));
    const response = accountJson(
      {
        error: "服务暂时不可用，请稍后重试。填写内容仍保留。",
        retryable: true,
      },
      503,
    );
    response.headers.set("Retry-After", "1");
    return response;
  }
}

async function cloudRequestInMaintenanceEpoch(
  request: Request,
  env: CloudEnv,
  waitUntil?: (work: Promise<unknown>) => void,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    ["GET", "HEAD"].includes(request.method) &&
    (isPublicPage(url.pathname) || isPublicStaticAsset(url.pathname))
  )
    return null;
  if (
    url.pathname.startsWith("/api/local/v2/") &&
    (await hasEmailInvitationSchema(env.DB))
  ) {
    const guarded = await accountAuth(request, env, {
      legacyRole: sessionRole,
      destination: loginDestination,
      waitUntil,
      readOnlyIdentity:
        request.method === "GET" && url.pathname === "/api/local/v2/me",
    });
    if (guarded.response) return guarded.response;
  }
  if (url.pathname.startsWith("/api/local/v2/"))
    return stage2PublicRequest(request, env, waitUntil);
  let identity: Identity | undefined;
  if (accountMode(env)) {
    const result = await accountAuth(request, env, {
      legacyRole: sessionRole,
      destination: loginDestination,
      waitUntil,
    });
    if (result.response) return result.response;
    identity = result.identity;
    if (!identity) return accountJson({ error: "请先登录工作台" }, 401);
    if (identity.role === "user") {
      if (
        request.method === "GET" &&
        [
          "/api/local/data",
          "/api/local/tasks/data",
          "/api/local/tasks/detail",
        ].includes(url.pathname)
      ) {
        const runtime = stage2Runtime(env);
        if (runtime) {
          try {
            const own = await runtime.project(
              request,
              url.pathname === "/api/local/tasks/data",
            );
            if (own) {
              if (url.pathname === "/api/local/tasks/detail")
                return userRequest(request, env, identity, own);
              own.account = { id: identity.id, username: identity.username };
              own.userRole = "user";
              own.accountPreview = true;
              own.storageMode = "cloud";
              // Projection metadata describes this successful read, not the
              // empty snapshot created when the account first registered.
              const readAt = new Date();
              own.readAt = readAt.toISOString();
              own.today = new Intl.DateTimeFormat("sv-SE", {
                timeZone: "Asia/Shanghai",
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
              }).format(readAt);
              own.end = new Date(
                Date.parse(own.today + "T12:00:00+08:00") + 6 * 86400000,
              )
                .toISOString()
                .slice(0, 10);
              const projectedResponse = accountJson(
                url.pathname === "/api/local/tasks/data"
                  ? {
                      tasks: own.tasks,
                      taskSync: own.taskSync,
                      sync: own.sync,
                      account: own.account,
                      readAt: own.readAt,
                      today: own.today,
                      end: own.end,
                    }
                  : own,
              );
              if (url.pathname === "/api/local/tasks/data") {
                const confirmed = await accountAuth(request, env, {
                  legacyRole: sessionRole,
                  destination: loginDestination,
                  waitUntil,
                });
                if (confirmed.response) return confirmed.response;
                if (
                  !confirmed.identity ||
                  confirmed.identity.id !== identity.id
                )
                  return accountJson({ error: "请重新登录" }, 401);
                return conditionalPrivateJson(
                  request,
                  projectedResponse,
                  `tasks:${identity.id}`,
                  true,
                );
              }
              return projectedResponse;
            }
          } catch (error) {
            if (error instanceof AccessError) return accessErrorResponse(error);
            return accountJson({ error: "本人任务状态暂时不可用" }, 503);
          }
        }
      }
      return userRequest(request, env, identity);
    }
    // Only reviewed shell assets can reach the framework/static fallback.
    if (!url.pathname.startsWith("/api/") && !safeShell(url.pathname))
      return accountJson({ error: "未找到此功能" }, 404);
  } else {
    if (!env.LOGIN_PASSWORD_HASH || !env.SESSION_SECRET)
      return json({ error: "云端登录尚未配置" }, 503);
    if (request.method === "POST") {
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin)
        return json({ error: "来源不允许" }, 403);
    }
    if (url.pathname === "/auth/login" && request.method === "GET")
      return loginPage(
        loginDestination(url.searchParams.get("returnTo"), url.origin),
      );
    if (url.pathname === "/auth/login" && request.method === "POST") {
      if (Number(request.headers.get("Content-Length")) > 4096)
        return json({ error: "输入过长" }, 400);
      const form = await request.formData(),
        username = form.get("username"),
        password = form.get("password");
      const target =
          username === "admin"
            ? "admin"
            : username === "preview"
              ? "preview"
              : "unknown",
        ip = request.headers.get("CF-Connecting-IP") || "local";
      const ipId = await digest(ip + env.SESSION_SECRET),
        accountId = await digest(
          "account:" + ip + ":" + target + ":" + env.SESSION_SECRET,
        ),
        now = Date.now();
      // Reserve both budgets in one SQLite/D1 statement. Parallel attempts cannot
      // all observe the old count, and preview success never resets admin's key.
      const reserved = await env.DB.prepare(
        `WITH buckets(id) AS (SELECT ? UNION ALL SELECT ?)
     INSERT INTO login_attempts(id,window_start,attempts)
     SELECT id,?,1 FROM buckets WHERE NOT EXISTS(SELECT 1 FROM login_attempts WHERE id IN (?,?) AND ?-window_start<900000 AND attempts>=5)
     ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN ?-window_start>=900000 THEN 1 ELSE attempts+1 END,
      window_start=CASE WHEN ?-window_start>=900000 THEN excluded.window_start ELSE window_start END
     RETURNING id,window_start,attempts`,
      )
        .bind(ipId, accountId, now, ipId, accountId, now, now, now)
        .all<{ id: string; window_start: number; attempts: number }>();
      if (reserved.success !== true || !Array.isArray(reserved.results))
        return json({ error: "登录服务暂时不可用，请稍后重试" }, 503);
      if (reserved.results.length !== 2)
        return json({ error: "尝试次数较多，请 15 分钟后再试" }, 429);
      const hash =
        typeof password === "string" && password.length <= 200
          ? await digest(password)
          : "";
      const role: SessionRole | null =
        username === "admin" && hash === env.LOGIN_PASSWORD_HASH
          ? "admin"
          : !hasNativeAccountPolicy(env.DB) &&
              username === "preview" &&
              !!env.PREVIEW_PASSWORD_HASH &&
              hash === env.PREVIEW_PASSWORD_HASH
            ? "preview"
            : null;
      if (!role)
        return new Response("用户名或密码不正确，请返回重试。", {
          status: 401,
          headers: {
            "Content-Type": "text/plain;charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      const own = reserved.results.find((r) => r.id === accountId)!,
        ipBudget = reserved.results.find((r) => r.id === ipId)!;
      // Clear only this account's prior reservations and remove this successful
      // request from the shared IP total. Preserve other roles and later attempts.
      await env.DB.prepare(
        "UPDATE login_attempts SET attempts=MAX(0,attempts-CASE WHEN id=? THEN ? ELSE 1 END) WHERE (id=? AND window_start=?) OR (id=? AND window_start=?)",
      )
        .bind(
          accountId,
          own.attempts,
          accountId,
          own.window_start,
          ipId,
          ipBudget.window_start,
        )
        .run();
      return new Response(null, {
        status: 303,
        headers: {
          Location: loginDestination(form.get("returnTo"), url.origin),
          "Set-Cookie": `__Host-workbench=${await sessionToken(env.SESSION_SECRET, role)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800`,
          "Cache-Control": "no-store",
        },
      });
    }
  }
  const role =
    identity?.role || (await sessionRole(request, env.SESSION_SECRET!));
  if (role === "user")
    return accountJson({ error: "此账号预览暂未开放这项功能" }, 403);
  if (!role || (hasNativeAccountPolicy(env.DB) && role === "preview"))
    return url.pathname.startsWith("/api/")
      ? json({ error: "请先登录工作台" }, 401)
      : new Response(null, {
          status: 303,
          headers: {
            Location:
              "/auth/login?returnTo=" +
              encodeURIComponent(
                loginDestination(url.pathname + url.search, url.origin),
              ),
            "Cache-Control": "no-store",
          },
        });
  if (url.pathname === "/auth/me" && request.method === "GET") {
    const token =
      request.headers
        .get("Cookie")
        ?.match(/(?:^|;\s*)__Host-workbench=([^;]+)/)?.[1] || "";
    return accountJson({
      account: { id: "legacy:" + role, username: role, role },
      csrfToken: await csrfToken({
        id: "legacy:" + role,
        username: role,
        role,
        token,
        legacy: true,
      }),
      accountPreview: false,
      modelProvider: modelProviderName(env.MODEL_PROVIDER),
    });
  }
  if (url.pathname === "/auth/logout" && request.method === "POST")
    return new Response(null, {
      status: 303,
      headers: {
        Location: "/auth/login",
        "Set-Cookie":
          "__Host-workbench=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
      },
    });
  if (url.pathname.startsWith("/__private/"))
    return json({ error: "请从课程资料入口打开" }, 404);
  // The password-admin account is a recovery identity. Academic data and model
  // routes now belong exclusively to native UUID accounts through v2 services.
  if (
    hasNativeAccountPolicy(env.DB) &&
    request.method === "GET" &&
    ["/api/local/data", "/api/local/tasks/data"].includes(url.pathname)
  )
    return accountJson({
      ...emptyAccountData(),
      userRole: "admin",
      account: { id: "legacy:admin", username: "admin", role: "admin" },
      accountPreview: false,
      recoveryOnly: true,
      storageMode: "cloud",
    });
  if (hasNativeAccountPolicy(env.DB) && url.pathname.startsWith("/api/local/"))
    return accountJson(
      { error: "旧 admin 仅作恢复入口，请登录本人账号使用学习功能" },
      403,
    );
  if (
    role === "preview" &&
    request.method === "POST" &&
    retiredPreviewWrites.has(url.pathname)
  )
    return retiredLegacyWrite(url.pathname);
  // 共同权限守卫：非 admin 的任何写入、批改、入账、拆题、同步请求在读取请求体之前拒绝；以后新增的写接口同样经过这里（退出登录已在上方处理）。
  if (role !== "admin" && request.method !== "GET" && request.method !== "HEAD")
    return json(
      { error: "预览模式：此操作只在当前页面体验，不会提交云端" },
      403,
    );
  if (
    url.pathname.startsWith("/api/local/tasks/") &&
    url.pathname != "/api/local/tasks/data" &&
    request.method === "GET" &&
    role !== "admin"
  )
    return json({ error: "预览账号不能读取私人任务详情" }, 403);
  if (url.pathname.startsWith("/api/local/history") && role !== "admin")
    return json({ error: "预览模式不读取个人练习记录" }, 403);
  // Retired writes are recognized only after the existing session and role
  // boundaries. Historical answers and reports remain available through GET.
  if (request.method === "POST" && retiredLegacyWrites.has(url.pathname))
    return retiredLegacyWrite(url.pathname);
  try {
    if (
      url.pathname === "/api/local/tasks/detail" &&
      request.method === "GET"
    ) {
      try {
        const data = await taskData(env, "admin"),
          task = findOwnTask(data.tasks, url.searchParams.get("id") || "");
        if (!task)
          return accountJson({ error: "任务不存在或不属于此账号" }, 404);
        return accountJson(
          await readOwnTaskDetail(
            env.DB,
            "legacy:admin",
            task,
            data.sync.notionReadAt,
            accountMode(env),
          ),
        );
      } catch (error) {
        return accountJson(
          {
            error:
              error instanceof TaskDetailInputError
                ? error.message
                : "任务详情暂时不可用，请稍后重试",
          },
          error instanceof TaskDetailInputError ? 400 : 503,
        );
      }
    }
    if (
      [
        "/api/local/history",
        "/api/local/history/meta",
        "/api/local/history/session",
        "/api/local/history/question",
      ].includes(url.pathname) &&
      request.method === "GET"
    ) {
      const db = {
        all: async (sql: string, values: unknown[]) => {
          const r = await env.DB.prepare(sql)
            .bind(...values)
            .all();
          if (r.success !== true || !Array.isArray(r.results))
            throw new ReadUnavailable("练习历史暂时无法读取，请稍后重试");
          return r.results;
        },
        first: async (sql: string, values: unknown[]) =>
          env.DB.prepare(sql)
            .bind(...values)
            .first(),
      };
      const result = await historyApi(db, url, true);
      return json(result, "notFound" in result ? 404 : 200);
    }
    if (
      url.pathname === "/api/local/history/recent" &&
      request.method === "GET"
    ) {
      const course = url.searchParams.get("course") || "";
      if (!/^[A-Z0-9]{1,16}$/.test(course)) throw new Error("课程无效");
      const limit = Number(url.searchParams.get("limit") || 3);
      if (!Number.isInteger(limit) || limit < 1 || limit > 12)
        throw new Error("数量无效");
      return json(await recentSessions(env, course, limit));
    }
    if (
      url.pathname === "/api/local/history/capabilities" &&
      request.method === "GET"
    )
      return json(await archiveCapability(env.DB));
    if (url.pathname === "/api/local/tasks/data" && request.method === "GET")
      return json(await taskData(env, role));
    if (url.pathname === "/api/local/tasks/status" && request.method === "GET")
      return json((await taskData(env, role)).taskSync);
    if (url.pathname === "/api/local/tasks/save" && request.method === "POST") {
      const data = await snapshot(env);
      return json(
        await saveSiteTask(
          env,
          data,
          await requestBody(request),
          adminTaskScope,
        ),
      );
    }
    // Retired webpage clients must refresh, rather than enqueue or issue
    // external Notion calls. The local assistant's separate Notion flow stays intact.
    if (
      ["pull", "body", "operations", "retry", "sync", "check"].some(
        (route) => url.pathname === "/api/local/tasks/" + route,
      ) ||
      url.pathname === "/api/local/notion-refresh"
    )
      return json({ error: "任务保存方式已更新，请刷新页面后重试" }, 410);
    if (url.pathname === "/api/local/data" && request.method === "GET")
      return json(await cloudData(env, role, identity));
    if (url.pathname === "/api/local/file" && request.method === "GET") {
      const filePath = url.searchParams.get("path") || "";
      const data = await snapshot(env),
        asset = (role === "admin" ? data.fileAssets : data.previewAssets)?.[
          filePath
        ];
      if (role !== "admin" && !asset)
        return json({ error: "预览账号不能打开这份资料" }, 403);
      if (!asset) return json({ error: "资料不存在" }, 404);
      const r = await env.ASSETS.fetch(
        new Request(new URL(asset.url, url.origin), {
          headers: request.headers.get("Range")
            ? { Range: request.headers.get("Range")! }
            : {},
        }),
      );
      const headers = new Headers(r.headers);
      headers.set("Content-Type", asset.type);
      headers.set("Cache-Control", "private, no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      if (!["application/pdf", "image/png", "image/jpeg"].includes(asset.type))
        headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
      return revalidatedPrivatePdf(
        request,
        new Response(r.body, { status: r.status, headers }),
        `${identity?.id ?? role}:${filePath}:${asset.version ?? ""}`,
      );
    }
    if (url.pathname.startsWith("/api/local/"))
      return json({ error: "未找到此功能" }, 404);
  } catch (e) {
    if (e instanceof ReleaseMaintenanceError) throw e;
    return json(
      { error: e instanceof Error ? e.message : "请求失败，请重试" },
      e instanceof SiteTaskConflict
        ? 409
        : e instanceof ReadUnavailable || e instanceof SiteTaskUnavailable
          ? 503
          : 400,
    );
  }
  return null;
}
