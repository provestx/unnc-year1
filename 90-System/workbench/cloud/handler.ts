import { taskTiming, weekWindow } from "../lib/beijing-time.mjs";
import type {
  Data,
  Review,
  ReviewItem,
  Session,
  Item,
  DrillAttempt,
} from "../lib/workbench-types";
import {
  chinaDate,
  gradeItem,
  isDontKnowAnswer,
  graderModel,
  unchanged,
  schedule,
  type GraderEnv,
} from "./grader";
import {
  canonicalSession,
  effectiveSubquestions,
  validateDrillProgress,
} from "../lib/recall.mjs";
import { guidedReviewItems } from "../lib/drill.mjs";
import { loadFollowups, generateFollowups } from "./followups";
import { routineFetch, type RoutineFireNamespace } from "./routine-fire";
import type { TaskEnv } from "./tasks";
import {
  overlaySiteTasks,
  saveSiteTask,
  SiteTaskConflict,
  SiteTaskUnavailable,
  type SiteTaskScope,
} from "./site-tasks";
import {
  archivePractice,
  isArchived,
  archiveGuard,
  archiveCapability,
} from "./archives";
import { historyApi } from "../lib/history.mjs";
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
  resolveAccountIdentity,
  type Identity,
} from "./accounts";
import {
  findOwnTask,
  readOwnTaskDetail,
  TaskDetailInputError,
} from "./task-details";
import { stage2PublicRequest, stage2Runtime } from "./stage2-runtime";
import { accessErrorResponse } from "./access/identity";
import { AccessError } from "./access/grants";
import { IntakeError } from "../lib/intake/errors";
import { bytesHash, requestHash } from "../lib/intake/primitives";
import { legacyModelRound } from "./model-egress";
import { DailyUsageError } from "./intake/daily-usage";
import { runSiteWrite } from "./access/site-writes";
import {
  hasSiteMaintenance,
  readSiteMaintenance,
  siteMaintenanceResponse,
} from "./access/site-maintenance";
import { ReleaseMaintenanceError } from "../lib/access/release-maintenance";
import {
  assertMaintenanceOpen,
  hasReleaseMaintenance,
  maintenanceSnapshot,
  withMaintenanceEpoch,
} from "./access/release-maintenance";
export type CloudEnv = TaskEnv &
  GraderEnv & {
    DB: D1Database;
    ASSETS: Fetcher;
    ACCOUNTS_ENABLED?: string;
    REGISTRATION_PASSWORD_HASH?: string;
    ACCOUNT_PREVIEW?: string;
    ACCOUNT_PREVIEW_HTTP_ORIGIN?: string;
    LOGIN_PASSWORD_HASH?: string;
    PREVIEW_PASSWORD_HASH?: string;
    SESSION_SECRET?: string;
    IMPORT_ROUTINE_TOKEN?: string;
    ROUTINE_FIRE?: RoutineFireNamespace;
    STAGE2_ACCESS_ENABLED?: string;
    STAGE2_MAINTENANCE_ENABLED?: string;
  };
// 账号身份只来自服务端签名会话：admin 可上云保存、批改、入账；preview 只读 admin 当前状态，所有操作留在浏览器内存（AGENTS.md 工具与资料分工第 10 条）。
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
// “云端同步”定时任务（claude.ai/code/routines）：网页批改入账 + Notion／日历对齐；令牌为 Cloudflare Secret IMPORT_ROUTINE_TOKEN，由用户本人在定时任务页面生成并填写。
const SYNC_ROUTINE = "trig_01Wu7eFS64Wx1tkN6jWKMLj9",
  SYNC_COOLDOWN_MS = 600000;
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
const gradingMessages: Partial<Record<DailyUsageError["code"], string>> = {
  ATTEMPT_REPLAY:
    "该请求已处理或发送状态待确认，未重复调用模型。请等待或查看已有结果。",
  DAY_CHANGED:
    "请求跨越北京时间日期，本轮已停止。作答仍保留，请查看状态后再试。",
};
const gradingError = (error: unknown, status = 502) => {
  if (error instanceof ReleaseMaintenanceError) throw error;
  return json(
    error instanceof DailyUsageError
      ? {
          error: gradingMessages[error.code] ?? error.message,
          code: error.code,
          remaining: error.remaining,
        }
      : { error: error instanceof Error ? error.message : "批改失败" },
    error instanceof DailyUsageError ? error.status : status,
  );
};
async function legacyRound<T>(
  request: Request,
  env: CloudEnv,
  role: SessionRole,
  operationId: unknown,
  context: unknown,
  calls: number,
  run: (scoped: CloudEnv) => Promise<T>,
  questions = calls,
) {
  const sourceHash = await requestHash(await snapshot(env));
  return legacyModelRound(
    env,
    `legacy:${role}`,
    operationId,
    context,
    calls,
    async () => {
      const currentRole = accountMode(env)
        ? (
            await resolveAccountIdentity(env, request, sessionRole, {
              touchSession: false,
            })
          )?.role
        : await sessionRole(request, env.SESSION_SECRET!);
      if (
        currentRole !== role ||
        (await requestHash(await snapshot(env))) !== sourceHash
      )
        throw new IntakeError("FORBIDDEN", 403);
    },
    (scoped) => run(scoped as CloudEnv),
    questions,
  );
}
const gradeQuestions = (sess: Session) =>
  sess.drillFlow === "guided-v1"
    ? 0
    : sess.mode === "drill"
      ? new Set(
          sess.items.filter((i) => i.state === "answered").map((i) => i.id),
        ).size
      : sess.items.filter((i) => i.state === "answered").length;
const gradeCalls = (sess: Session) => {
  if (sess.drillFlow === "guided-v1") return 0;
  if (sess.mode !== "drill")
    return sess.items.filter(
      (item) => item.state === "answered" && !isDontKnowAnswer(item.answer),
    ).length;
  return [
    ...new Set(
      sess.items
        .filter((item) => item.state === "answered")
        .map((item) => item.id),
    ),
  ].filter(
    (id) =>
      !sess.items
        .filter((item) => item.id === id)
        .every(
          (item) => item.state === "answered" && item.answer.trim() === "不会",
        ),
  ).length;
};
const gradingSetupError = (env: CloudEnv, sess: Session) =>
  gradeCalls(sess) > 0 && !env.GRADER_API_KEY
    ? json(
        { error: "云端批改尚未配置：请在 Cloudflare 添加 GRADER_API_KEY" },
        503,
      )
    : null;
const gradedResponse = (
  env: CloudEnv,
  items: ReviewItem[],
  startedAt: string,
  gradedAt = new Date().toISOString(),
) =>
  json({
    status: "graded",
    startedAt,
    gradedAt,
    importedAt: null,
    model: graderModel(env),
    error: null,
    items,
    effectiveAnswers: items.filter((i) => !!i.verdict).length,
  } satisfies Review);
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
      !/^\/(?:tasks(?:\/[A-Za-z0-9_-]{1,120})?|courses|practice(?:\/(?:mastery|drill))?|history(?:\/course\/[A-Z0-9]{1,16})?|sync)?\/?$/.test(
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
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录 · UNNC 学习工作台</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px system-ui;background:#f4f6f5;color:#203b35}main{background:white;padding:40px;max-width:360px;width:calc(100% - 100px);border:1px solid #e1e7e4;border-radius:20px}small{letter-spacing:2px;color:#70837c}h1{font-size:28px}p{line-height:1.7;color:#66766f}label{display:block;margin:24px 0 8px}input,button{width:100%;box-sizing:border-box;padding:13px;border-radius:8px;font:inherit}input{border:1px solid #cfd9d3}button{margin-top:18px;border:0;background:#203b35;color:white;cursor:pointer}a{color:#203b35}</style><main><small>UNNC · PERSONAL WORKSPACE</small><h1>登录学习工作台</h1><p>你的课程资料和练习记录，登录后查看。</p><form method="post" action="/auth/login"><input type="hidden" name="returnTo" value="${escapeAttribute(returnTo)}"><label for="username">用户名</label><input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="64"><label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="200"><button>进入工作台</button></form></main></html>`,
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
    items,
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
// 快照导入后才批改的轮次尚未写回学习目录，先把新掌握度、复习日期和下次题干叠加到快照上。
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
        q.mastery = i.mastery;
        q.streak = i.streak;
        q.last = i.last;
        q.next = i.next;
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
  data.courses.forEach(
    (c) =>
      (c.mastery = Object.fromEntries(
        ["未作答", "未掌握", "模糊", "掌握"].map((m) => [
          m,
          data.questions.filter(
            (q) => q.course === c.id && q.active && q.mastery === m,
          ).length,
        ]),
      )),
  );
}
async function snapshot(env: CloudEnv): Promise<Snapshot> {
  try {
    const row = await env.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id=?",
    )
      .bind("personal")
      .first<{ payload: string }>();
    if (!row) throw new Error("missing");
    return JSON.parse(row.payload);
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
  const data = await snapshot(env),
    now = new Date();
  const { today, end } = weekWindow(now);
  data.today = today;
  data.end = end;
  data.week =
    data.weekRanges?.find((w) => w.start <= today && w.end >= today)?.week ||
    "未登记";
  data.readAt = now.toISOString();
  data.storageMode = "cloud";
  data.project = "云端资料库";
  const reviews = await reviewRows(env, data);
  applyReviews(data, reviews);
  await loadFollowups(env, data.questions);
  data.questions.forEach((q) => (q.due = q.active && q.next <= today));
  data.courses.forEach(
    (c) =>
      (c.due = data.questions.filter((q) => q.course === c.id && q.due).length),
  );
  await overlaySiteTasks(env, data, adminTaskScope);
  data.tasks.forEach((t) =>
    Object.assign(t, taskTiming(t, { today, end }, now)),
  );
  const recent =
    role === "admin"
      ? await recentSessions(env)
      : {
          sessions: [],
          archiveCapability: await archiveCapability(env.DB),
          readWarnings: [],
        };
  data.sessions = recent.sessions;
  data.readWarnings = recent.readWarnings;
  data.sync.liveConfigured = false;
  data.cloudSync = await cloudSync(env);
  data.userRole = role;
  if (identity) data.account = { id: identity.id, username: identity.username };
  if (role !== "admin") {
    // preview 看到 admin 当前的掌握度、复习日期、题干和任务勾选，但看不到练习记录、批改依据、报告类资料和同步会话链接。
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

async function saveSession(request: Request, env: CloudEnv) {
  const input = await requestBody(request),
    snap = await snapshot(env);
  applyReviews(snap, await reviewRows(env, snap));
  await loadFollowups(env, snap.questions);
  const id = input.id || crypto.randomUUID();
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("练习 ID 无效");
  if (await isArchived(env.DB, id)) throw new Error("本轮已在回收站，请先恢复");
  const old = await env.DB.prepare(
    "SELECT * FROM cloud_sessions WHERE id=? AND owner IN ('admin','personal')",
  )
    .bind(id)
    .first<{
      owner: string;
      created_at: string;
      updated_at: string;
      status: string;
      payload: string;
    }>();
  // A network retry may arrive after the original write succeeded. Only a UUID
  // request token already stored in this admin session can replay that response.
  if (input.requestId && !/^[a-f0-9-]{36}$/.test(input.requestId))
    throw new Error("保存请求无效");
  if (
    old &&
    input.requestId &&
    JSON.parse(old.payload).requestId === input.requestId
  )
    return json({
      ...JSON.parse(old.payload),
      id,
      status: old.status,
      createdAt: old.created_at,
      updatedAt: old.updated_at,
    });
  if (old?.status === "awaiting-review")
    throw new Error("已结束的练习保留原文，请开始新一轮");
  if (old && input.updatedAt !== old.updated_at)
    throw new Error("草稿已在其他页面更新，请重新打开");
  const payload = {
    ...canonicalSession(
      input,
      snap.questions,
      old ? JSON.parse(old.payload) : null,
    ),
    ...(input.requestId ? { requestId: input.requestId } : {}),
  };
  validateDrillProgress(input, payload, old ? JSON.parse(old.payload) : null);
  const time = new Date(
      Math.max(Date.now(), (Date.parse(old?.updated_at || "") || 0) + 1),
    ).toISOString(),
    status = input.finish ? "awaiting-review" : "draft";
  const archiveCondition = await archiveGuard(env.DB, "cloud_sessions.id");
  const result = await runSiteWrite(
    env.DB,
    env.DB.prepare(
      "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,status=excluded.status,payload=excluded.payload WHERE cloud_sessions.owner=excluded.owner AND cloud_sessions.status='draft' AND cloud_sessions.updated_at=?" +
        archiveCondition,
    ).bind(
      id,
      old?.owner || "admin",
      old?.created_at || time,
      time,
      status,
      JSON.stringify(payload),
      old?.updated_at || "",
    ),
  );
  if (!result.meta.changes) throw new Error("练习已结束或无法保存，请刷新");
  return json({
    ...payload,
    id,
    status,
    createdAt: old?.created_at || time,
    updatedAt: time,
  });
}

async function revisionFor(
  env: CloudEnv,
  data: Snapshot,
  item: Item,
  origin: string,
  role: SessionRole = "admin",
) {
  const dir = data.courses.find((c) => c.id === item.course)?.dir,
    asset = dir
      ? (role === "admin" ? data.fileAssets : data.previewAssets)?.[
          `${dir}/${item.week}/revision.md`
        ]
      : undefined;
  if (!asset)
    throw new Error(
      `缺少 ${item.course} ${item.week} 的 revision.md，无法批改`,
    );
  const r = await env.ASSETS.fetch(new Request(new URL(asset.url, origin)));
  if (!r.ok) throw new Error("revision.md 读取失败");
  return r.text();
}
async function checkDrill(
  env: CloudEnv,
  sess: Session,
  answer: unknown,
  origin: string,
  role: SessionRole = "admin",
): Promise<DrillAttempt> {
  if (
    sess.mode !== "drill" ||
    !Number.isInteger(sess.index) ||
    !sess.items[sess.index]
  )
    throw new Error("当前追问小问无效");
  if (typeof answer !== "string" || !answer.trim() || answer.length > 10000)
    throw new Error("请填写回答或选择不会");
  if (!env.GRADER_API_KEY)
    throw new Error("云端批改尚未配置：请在 Cloudflare 添加 GRADER_API_KEY");
  const data = await snapshot(env),
    item = { ...sess.items[sess.index], answer, state: "answered" as const };
  const result = await gradeItem(
    env,
    item,
    data.questions.find((q) => q.id === item.id),
    data.courses.find((c) => c.id === item.course)?.name || "",
    await revisionFor(env, data, item, origin, role),
    chinaDate(new Date()),
    true,
    true,
  );
  if (!result.keyPoints.length) throw new Error("批改未返回对应要点，请重试");
  return {
    answer,
    checkedAt: new Date().toISOString(),
    verdict: result.verdict!,
    gaps: result.gaps,
    misconceptions: result.misconceptions,
    keyPoints: result.keyPoints,
    uncertain: result.uncertain,
    usage: result.usage,
  };
}
// Admin checks are stored in the draft, never in the independent mastery ledger.
async function drillAnswer(request: Request, env: CloudEnv) {
  const input = await requestBody(request);
  if (typeof input.id !== "string" || !/^[a-f0-9-]{36}$/.test(input.id))
    throw new Error("练习 ID 无效");
  if (await isArchived(env.DB, input.id))
    throw new Error("本轮已在回收站，请先恢复");
  const row = await env.DB.prepare(
    "SELECT * FROM cloud_sessions WHERE id=? AND owner IN ('admin','personal')",
  )
    .bind(input.id)
    .first<{
      owner: string;
      created_at: string;
      updated_at: string;
      status: string;
      payload: string;
    }>();
  if (!row) return json({ error: "练习不存在" }, 404);
  if (row.status !== "draft")
    throw new Error("已结束的练习保留原文，请开始新一轮");
  if (input.updatedAt !== row.updated_at)
    throw new Error("草稿已在其他页面更新，请重新打开");
  const sess = JSON.parse(row.payload) as Session,
    current = sess.items[sess.index];
  if (sess.mode !== "drill" || !current) throw new Error("当前追问小问无效");
  if (
    current.drillAttempts?.at(-1)?.answer === input.answer &&
    current.answer === input.answer
  )
    return json({
      ...sess,
      id: input.id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      status: row.status,
    });
  let attempt: DrillAttempt;
  try {
    attempt = await legacyRound(
      request,
      env,
      "admin",
      input.operationId,
      { route: "drill", id: input.id, index: sess.index, answer: input.answer },
      1,
      (scoped) =>
        checkDrill(scoped, sess, input.answer, new URL(request.url).origin),
    );
  } catch (e) {
    return gradingError(e);
  }
  current.answer = attempt.answer;
  current.state = "answered";
  current.drillAttempts = [...(current.drillAttempts || []), attempt];
  sess.drillFlow = "guided-v1";
  const time = new Date(
    Math.max(Date.now(), Date.parse(row.updated_at) + 1),
  ).toISOString();
  const archiveCondition = await archiveGuard(env.DB, "cloud_sessions.id");
  const saved = await runSiteWrite(
    env.DB,
    env.DB.prepare(
      "UPDATE cloud_sessions SET payload=?,updated_at=? WHERE id=? AND owner=? AND status='draft' AND updated_at=?" +
        archiveCondition,
    ).bind(JSON.stringify(sess), time, input.id, row.owner, row.updated_at),
  );
  if (!saved.meta.changes) throw new Error("草稿已在其他页面更新，请重新打开");
  return json({
    ...sess,
    id: input.id,
    createdAt: row.created_at,
    updatedAt: time,
    status: "draft",
  });
}
// Preview answers and checks are returned only to this page; zero database writes.
async function previewDrillAnswer(request: Request, env: CloudEnv) {
  const input = await requestBody(request),
    snap = await snapshot(env);
  applyReviews(snap, await reviewRows(env, snap));
  await loadFollowups(env, snap.questions);
  const sess = canonicalSession(input, snap.questions, null) as Session;
  return json(
    await legacyRound(
      request,
      env,
      "preview",
      input.operationId,
      { route: "preview-drill", session: sess },
      1,
      (scoped) =>
        checkDrill(
          scoped,
          sess,
          sess.items[sess.index]?.answer,
          new URL(request.url).origin,
          "preview",
        ),
    ),
  );
}

// 逐题批改的共用核心：admin 正式批改（存 cloud_reviews）与 preview 本页批改（不存储）都用它。
async function gradeItems(
  env: CloudEnv,
  sess: Session,
  origin: string,
  role: SessionRole = "admin",
): Promise<ReviewItem[]> {
  const data = await snapshot(env);
  applyReviews(data, await reviewRows(env, data));
  const today = chinaDate(new Date()),
    questions = new Map(data.questions.map((q) => [q.id, q])),
    revisions = new Map<string, Promise<string>>();
  if (sess.drillFlow === "guided-v1")
    return guidedReviewItems(sess, data.questions) as ReviewItem[];
  const revision = (course: string, week: string) => {
    const cacheKey = course + "/" + week;
    if (!revisions.has(cacheKey))
      revisions.set(
        cacheKey,
        revisionFor(env, data, { course, week } as Item, origin, role),
      );
    return revisions.get(cacheKey)!;
  };

  let items: ReviewItem[] = [];

  if (sess.mode === "drill") {
    // 精细追问：同一原题的多个小问归并为一条正式题级结果
    const uniqueIds = [...new Set(sess.items.map((i) => i.id))];
    items = await Promise.all(
      uniqueIds.map(async (qid) => {
        const subItems = sess.items.filter((i) => i.id === qid);
        const first = subItems[0];
        const prev = questions.get(qid);
        const allSkipped = subItems.every((s) => s.state !== "answered");
        const hasSkippedOrPending = subItems.some(
          (s) => s.state !== "answered",
        );

        if (allSkipped) {
          const un = unchanged(first, prev);
          un.question = subItems
            .map((s) => `小问 ${s.subIndex || 1}：${s.question}`)
            .join("\n");
          un.answer = subItems
            .map(
              (s) =>
                `小问 ${s.subIndex}（${s.question}）[${s.state}]：\n${s.answer}`,
            )
            .join("\n\n");
          un.drillCompleted = false;
          un.originalQuestion = first.originalQuestion;
          un.subItems = subItems.map((s) => ({
            subIndex: s.subIndex || 1,
            subTotal: s.subTotal || subItems.length,
            question: s.question,
            answer: s.answer,
            state: s.state,
          }));
          return un;
        }

        const consolidatedStem = subItems
          .map((s) => `小问 ${s.subIndex || 1}：${s.question}`)
          .join("\n");
        const consolidatedAns = subItems
          .map(
            (s) =>
              `小问 ${s.subIndex || 1}（${s.question}）[${s.state === "answered" ? "已回答" : "跳过/未答"}]：\n${s.answer || "（未作答/跳过）"}`,
          )
          .join("\n\n");
        const consolidatedItem: Item = {
          id: qid,
          question: consolidatedStem,
          course: first.course,
          week: first.week,
          answer: consolidatedAns,
          state: "answered",
        };

        if (
          subItems.every(
            (s) => s.state === "answered" && s.answer.trim() === "不会",
          )
        ) {
          const nextStem = subItems
            .map((s, i) => `${i + 1}. ${s.question}`)
            .join(" ");
          return {
            id: qid,
            question: consolidatedStem,
            answer: consolidatedAns,
            state: "answered",
            verdict: "错误",
            coreError: true,
            substantive: true,
            gaps: "学生选择“不会”或未作答",
            misconceptions: "",
            keyPoints: [],
            knowledgePoint: "",
            basis: "自主选择“不会”，按未掌握处理",
            uncertain: "",
            nextStem,
            nextQuestions: subItems.map((s) => s.question),
            nextQuestionsSource: nextStem,
            masteryBefore: prev?.mastery || "",
            subItems: subItems.map((s) => ({
              subIndex: s.subIndex || 1,
              subTotal: s.subTotal || subItems.length,
              question: s.question,
              answer: s.answer,
              state: s.state,
            })),
            originalQuestion: first.originalQuestion,
            drillCompleted: true,
            ...schedule(prev, "错误", true, today),
          };
        }

        const graded = await gradeItem(
          env,
          consolidatedItem,
          prev,
          data.courses.find((c) => c.id === first.course)?.name || "",
          await revision(first.course, first.week),
          today,
          true,
        );
        // 有子问被跳过或未作答时，不能仅凭已答子问全部正确就判整题全部掌握或增加连续正确
        if (hasSkippedOrPending) {
          if (graded.verdict === "正确") {
            graded.verdict = "部分正确";
            graded.coreError = false;
            const sched = schedule(prev, "部分正确", false, today);
            graded.mastery = sched.mastery;
            graded.streak = 0;
            graded.next = sched.next;
            graded.coreError = false;
            graded.substantive = false;
            graded.nextQuestions = [];
            graded.nextQuestionsSource = undefined;
            graded.nextStem = subItems
              .filter((s) => s.state !== "answered")
              .map((s, i) => `${i + 1}. ${s.question}`)
              .join(" ");
          }
          const skippedItems = subItems.filter((s) => s.state !== "answered");
          const note = `未完成小问：${skippedItems.map((s) => `小问 ${s.subIndex}（${s.question}）${s.state === "skipped" ? "跳过" : "未作答"}`).join("、")}`;
          graded.gaps = graded.gaps ? `${note}；${graded.gaps}` : note;
          graded.uncertain = graded.uncertain
            ? `${graded.uncertain}；未完成全部小问`
            : "未完成全部小问，保留待补状态";
        }

        if (hasSkippedOrPending) {
          const pending = subItems
            .filter((s) => s.state !== "answered")
            .map((s) => s.question);
          const merged = [
            ...new Set([...effectiveSubquestions(graded), ...pending]),
          ].slice(0, 10);
          graded.nextQuestions = merged;
          graded.nextStem = merged.map((q, i) => `${i + 1}. ${q}`).join(" ");
          graded.nextQuestionsSource = graded.nextStem;
        }
        graded.subItems = subItems.map((s) => ({
          subIndex: s.subIndex || 1,
          subTotal: s.subTotal || subItems.length,
          question: s.question,
          answer: s.answer,
          state: s.state,
        }));
        graded.originalQuestion = first.originalQuestion;
        graded.drillCompleted = !hasSkippedOrPending;
        return graded;
      }),
    );
  } else {
    items = await Promise.all(
      sess.items.map(async (item) => {
        const prev = questions.get(item.id);
        if (item.state !== "answered") return unchanged(item, prev);
        return gradeItem(
          env,
          item,
          prev,
          data.courses.find((c) => c.id === item.course)?.name || "",
          await revision(item.course, item.week),
          today,
        );
      }),
    );
  }

  return items;
}
// preview 本页批改（2026-10-10 用户开放）：题目与题干按服务端快照校验，回答只发给模型做这一次批改；不写 D1、不入账、不改变任何记录，结果只返回给当前页面。
async function previewGrade(request: Request, env: CloudEnv) {
  const input = await requestBody(request),
    snap = await snapshot(env);
  applyReviews(snap, await reviewRows(env, snap));
  await loadFollowups(env, snap.questions);
  const sess = canonicalSession(input, snap.questions, null) as Session;
  const setupError = gradingSetupError(env, sess);
  if (setupError) return setupError;
  const startedAt = new Date().toISOString();
  try {
    const items = await legacyRound(
      request,
      env,
      "preview",
      input.operationId,
      { route: "preview-grade", session: sess },
      gradeCalls(sess),
      (scoped) =>
        gradeItems(scoped, sess, new URL(request.url).origin, "preview"),
      gradeQuestions(sess),
    );
    return gradedResponse(env, items, startedAt);
  } catch (e) {
    return gradingError(e);
  }
}
async function gradeSession(request: Request, env: CloudEnv) {
  const { id, operationId } = await requestBody(request);
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id))
    throw new Error("练习 ID 无效");
  if (await isArchived(env.DB, id)) throw new Error("本轮已在回收站，请先恢复");
  const row = await env.DB.prepare(
    "SELECT status,payload FROM cloud_sessions WHERE id=? AND owner IN ('admin','personal')",
  )
    .bind(id)
    .first<{ status: string; payload: string }>();
  if (!row) return json({ error: "练习不存在" }, 404);
  if (row.status !== "awaiting-review")
    return json({ error: "请先结束本轮再批改" }, 400);
  const existing = await env.DB.prepare(
    "SELECT * FROM cloud_reviews WHERE session_id=?",
  )
    .bind(id)
    .first<ReviewRow>();
  if (existing?.status === "graded") return json(reviewFromRow(existing));
  const currentReview = async () => {
    try {
      const latest = await env.DB.prepare(
        "SELECT * FROM cloud_reviews WHERE session_id=?",
      )
        .bind(id)
        .first<ReviewRow>();
      if (!latest) return json({ error: "批改状态已变化，请重新读取" }, 409);
      return json(
        reviewFromRow(latest),
        latest.status === "grading" ? 202 : 200,
      );
    } catch {
      throw new ReadUnavailable("批改状态暂时无法读取，请稍后重试");
    }
  };
  const sess = JSON.parse(row.payload) as Session;
  const setupError = gradingSetupError(env, sess);
  if (setupError) return setupError;
  // 同一轮只允许一个批改进行；超过 5 分钟未完成视为中断，可重新开始。
  const insertGuard = await archiveGuard(env.DB, "s.id"),
    updateGuard = await archiveGuard(env.DB, "cloud_reviews.session_id"),
    now = Date.now(),
    previousStartedAt = existing?.started_at ?? null,
    previousTime = Date.parse(previousStartedAt || ""),
    // 每次 claim 的时间必须唯一；同毫秒重试或时钟回退也不能复用旧值。
    startedAt = new Date(
      Math.max(now, Number.isFinite(previousTime) ? previousTime + 1 : now),
    ).toISOString(),
    claim = await runSiteWrite(
      env.DB,
      env.DB.prepare(
        "INSERT INTO cloud_reviews(session_id,status,started_at) SELECT s.id,'grading',? FROM cloud_sessions s WHERE s.id=? AND s.owner IN ('admin','personal') AND s.status='awaiting-review'" +
          insertGuard +
          " ON CONFLICT(session_id) DO UPDATE SET status='grading',started_at=excluded.started_at,error=NULL WHERE (cloud_reviews.status='failed' OR (cloud_reviews.status='grading' AND cloud_reviews.started_at<?)) AND cloud_reviews.started_at IS ?" +
          updateGuard,
      ).bind(
        startedAt,
        id,
        new Date(now - 300000).toISOString(),
        previousStartedAt,
      ),
    );
  if (!claim.meta.changes) return currentReview();
  let items: ReviewItem[];
  try {
    items = await legacyRound(
      request,
      env,
      "admin",
      operationId,
      { route: "grade", id },
      gradeCalls(sess),
      (scoped) => gradeItems(scoped, sess, new URL(request.url).origin),
      gradeQuestions(sess),
    );
  } catch (e) {
    if (e instanceof ReleaseMaintenanceError) throw e;
    const message = e instanceof Error ? e.message : "批改失败";
    const failed = await runSiteWrite(
      env.DB,
      env.DB.prepare(
        "UPDATE cloud_reviews SET status='failed',error=? WHERE session_id=? AND status='grading' AND started_at=?",
      ).bind(message.slice(0, 500), id, startedAt),
    );
    if (!failed.meta.changes) return currentReview();
    return gradingError(e);
  }
  const gradedAt = new Date().toISOString(),
    completed = await runSiteWrite(
      env.DB,
      env.DB.prepare(
        "UPDATE cloud_reviews SET status='graded',graded_at=?,model=?,result=?,error=NULL WHERE session_id=? AND status='grading' AND started_at=?",
      ).bind(
        gradedAt,
        graderModel(env),
        JSON.stringify({ items }),
        id,
        startedAt,
      ),
    );
  if (!completed.meta.changes) return currentReview();
  return gradedResponse(env, items, startedAt, gradedAt);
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
// 唤起云端学习助手做一次云端同步；上一次未完成时 10 分钟内只唤起一次，重复点击返回上次的进度链接。
async function fireSync(env: CloudEnv, text: string) {
  if (!env.IMPORT_ROUTINE_TOKEN)
    return json(
      { error: "云端同步尚未配置：请在 Cloudflare 添加 IMPORT_ROUTINE_TOKEN" },
      503,
    );
  // 容忍粘贴时带上的空白和“Bearer ”前缀；格式不对时直接说明，不发请求。
  const token = env.IMPORT_ROUTINE_TOKEN.trim().replace(/^Bearer\s+/i, "");
  if (!token.startsWith("sk-ant-oat"))
    return json(
      {
        error:
          "同步令牌格式不对：应以 sk-ant-oat01- 开头，请在定时任务页面重新生成并粘贴",
      },
      503,
    );
  const firedAt = new Date().toISOString(),
    claim = await runSiteWrite(
      env.DB,
      env.DB.prepare(
        "INSERT INTO cloud_sync(id,fired_at) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET fired_at=excluded.fired_at,session_url=NULL WHERE cloud_sync.fired_at<? OR cloud_sync.finished_at>=cloud_sync.fired_at",
      ).bind(
        "routine",
        firedAt,
        new Date(Date.now() - SYNC_COOLDOWN_MS).toISOString(),
      ),
    );
  if (!claim.meta.changes)
    return json({ ...(await cloudSync(env)), started: false });
  try {
    const r = await routineFetch(
      env.ROUTINE_FIRE,
      `https://api.anthropic.com/v1/claude_code/routines/${SYNC_ROUTINE}/fire`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "anthropic-beta": "experimental-cc-routine-2026-04-01",
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text }),
      },
    );
    if (!r.ok) {
      const detail = await (
        r.json() as Promise<{ error?: { message?: string } }>
      ).then(
        (b) => b.error?.message || "",
        () => "",
      );
      throw new Error(
        (r.status === 401
          ? "同步令牌无效，请重新生成"
          : r.status === 403
            ? "Anthropic 拒绝了唤起请求"
            : r.status === 429
              ? "唤起次数已达每小时上限，请稍后再试"
              : "唤起学习助手失败") +
          `（${r.status}${detail ? "：" + detail.slice(0, 120) : ""}）`,
      );
    }
    const url =
      ((await r.json()) as { claude_code_session_url?: string })
        .claude_code_session_url || null;
    await runSiteWrite(
      env.DB,
      env.DB.prepare("UPDATE cloud_sync SET session_url=? WHERE id=?").bind(
        url,
        "routine",
      ),
    );
    return json({ ...(await cloudSync(env)), started: true });
  } catch (e) {
    if (e instanceof ReleaseMaintenanceError) throw e;
    await runSiteWrite(
      env.DB,
      env.DB.prepare(
        "UPDATE cloud_sync SET fired_at='' WHERE id=? AND fired_at=?",
      ).bind("routine", firedAt),
    );
    return json(
      { error: e instanceof Error ? e.message : "唤起学习助手失败" },
      502,
    );
  }
}
async function importSessions(request: Request, env: CloudEnv) {
  const { id } = await requestBody(request);
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id))
    throw new Error("练习 ID 无效");
  const review = await env.DB.prepare(
    "SELECT r.status,r.imported_at,r.result FROM cloud_reviews r JOIN cloud_sessions s ON s.id=r.session_id WHERE r.session_id=? AND s.owner IN ('admin','personal')",
  )
    .bind(id)
    .first<{
      status: string;
      imported_at: string | null;
      result: string | null;
    }>();
  if (review?.status !== "graded")
    return json({ error: "本轮尚未批改完成" }, 400);
  if (review.imported_at) return json({ error: "本轮已写入学习记录" }, 400);
  if (
    !JSON.parse(review.result || "{}").items?.some(
      (i: ReviewItem) => !!i.verdict,
    )
  )
    return json({ error: "本轮无有效作答，未计入学习状态；无需入账" }, 409);
  return fireSync(env, "网页按钮：立即入账（练习 " + id + "）");
}
async function splitQuestion(request: Request, env: CloudEnv) {
  const { id, operationId } = (await requestBody(request)) || {};
  if (typeof id !== "string" || !/^[A-Z0-9]+-W\d+-RQ\d+$/.test(id))
    return json({ error: "题目 ID 格式无效" }, 400);
  const snap = await snapshot(env);
  applyReviews(snap, await reviewRows(env, snap));
  await loadFollowups(env, snap.questions);
  const q = snap.questions.find((x) => x.id === id && x.active);
  if (!q) return json({ error: "题目不存在或已停用" }, 404);
  if (q.mastery !== "未掌握" && q.mastery !== "模糊")
    return json({ error: "题目当前无需精细追问" }, 400);
  const result = await legacyRound(
    request,
    env,
    "admin",
    operationId,
    { route: "split", id, source: q },
    1,
    (scoped) =>
      generateFollowups(scoped, q, async () => {
        const dir = snap.courses.find((c) => c.id === q.course)?.dir;
        const asset = dir
          ? snap.fileAssets[`${dir}/${q.week}/revision.md`]
          : undefined;
        if (!asset) throw new Error("缺少来源周 revision.md，无法拆题");
        const r = await env.ASSETS.fetch(
          new Request(new URL(asset.url, request.url)),
        );
        if (!r.ok) throw new Error("来源资料读取失败");
        return r.text();
      }),
    0,
  );
  return json({ id: q.id, ...result }, "pending" in result ? 202 : 200);
}

export async function cloudRequest(
  request: Request,
  env: CloudEnv,
  waitUntil?: (work: Promise<unknown>) => void,
): Promise<Response | null> {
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
  if (url.pathname.startsWith("/api/local/v2/"))
    return stage2PublicRequest(request, env, waitUntil);
  let identity: Identity | undefined;
  if (accountMode(env)) {
    const result = await accountAuth(request, env, {
      legacyRole: sessionRole,
      destination: loginDestination,
    });
    if (result.response) return result.response;
    identity = result.identity;
    if (!identity) return accountJson({ error: "请先登录工作台" }, 401);
    if (identity.role === "user") {
      if (
        request.method === "GET" &&
        ["/api/local/data", "/api/local/tasks/data"].includes(url.pathname)
      ) {
        const runtime = stage2Runtime(env);
        if (runtime) {
          try {
            const own = await runtime.project(request);
            if (own) {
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
              return accountJson(own);
            }
          } catch {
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
    url.pathname === "/api/local/preview/grade" &&
    request.method === "POST"
  ) {
    try {
      return await previewGrade(request, env);
    } catch (e) {
      if (e instanceof ReleaseMaintenanceError) throw e;
      return json(
        { error: e instanceof Error ? e.message : "请求失败，请重试" },
        e instanceof ReadUnavailable ? 503 : 400,
      );
    }
  }
  if (
    role === "preview" &&
    url.pathname === "/api/local/preview/drill-answer" &&
    request.method === "POST"
  ) {
    try {
      return await previewDrillAnswer(request, env);
    } catch (e) {
      if (e instanceof ReleaseMaintenanceError) throw e;
      if (e instanceof DailyUsageError) return gradingError(e);
      return json(
        { error: e instanceof Error ? e.message : "批改失败，可以重试" },
        400,
      );
    }
  }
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
    if (
      url.pathname === "/api/local/history/archive" &&
      request.method === "POST"
    ) {
      const capability = await archiveCapability(env.DB);
      if (capability.state !== "ready")
        return json(
          {
            error:
              capability.state === "migration-required"
                ? "回收站尚未完成升级，暂不能归档或恢复"
                : "暂时无法确认回收站可用状态，请重试",
            capability,
          },
          capability.state === "migration-required" ? 409 : 503,
        );
      return json(await archivePractice(env.DB, await requestBody(request)));
    }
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
    if (url.pathname === "/api/local/sessions" && request.method === "POST")
      return await saveSession(request, env);
    if (
      url.pathname === "/api/local/sessions/drill-answer" &&
      request.method === "POST"
    )
      return await drillAnswer(request, env);
    if (
      url.pathname === "/api/local/sessions/grade" &&
      request.method === "POST"
    )
      return await gradeSession(request, env);
    if (
      url.pathname === "/api/local/sessions/import" &&
      request.method === "POST"
    )
      return await importSessions(request, env);
    if (
      url.pathname === "/api/local/questions/split" &&
      request.method === "POST"
    )
      return await splitQuestion(request, env);
    if (url.pathname === "/api/local/sync" && request.method === "POST")
      return await fireSync(env, "网页按钮：云端同步");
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
      return new Response(r.body, { status: r.status, headers });
    }
    if (url.pathname.startsWith("/api/local/"))
      return json({ error: "未找到此功能" }, 404);
  } catch (e) {
    if (e instanceof ReleaseMaintenanceError) throw e;
    if (e instanceof DailyUsageError) return gradingError(e);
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
