import { invitationOrigin, isLegacyOrigin } from "../lib/study-sites.mjs";
import { revalidatedPrivatePdf } from "./private-file-cache";
import { projectSnapshot } from "../lib/learning/retired-projection.mjs";
import { visitorPage } from "./visitor-page";
import { modelProviderName } from "../lib/model-provider";
import { authPageStyles } from "./auth-page-styles";
import { emailIssueScript, inviteCopyScript } from "./email-page-scripts";
import {
  isAppPage,
  isPublicPage,
  isPublicStaticAsset,
} from "../lib/app-routes.mjs";
import { hexToBytes } from "@noble/hashes/utils.js";
import { timingSafeEqual } from "node:crypto";
import {
  AccountCryptoError,
  hashPassword,
  verifyPassword,
  randomToken,
  tokenHash,
  kdfSlot,
  kdfUnits,
  kdfNeedsUpgrade,
} from "./account-crypto.mjs";
export {
  hashPassword,
  verifyPassword,
  randomToken,
  tokenHash,
  kdfSlot,
  kdfUnits,
  kdfNeedsUpgrade,
} from "./account-crypto.mjs";
import {
  PasswordResetError,
  listResetAccounts,
  resetPassword,
  issueResetLink,
  redeemResetLink,
  issueEmailReset,
  redeemEmailReset,
} from "./password-reset.mjs";
import { startEmailBinding, confirmEmailBinding } from "./email-binding.mjs";
import { emailSender, hasEmailInvitationSchema } from "./email-sender";
import { oneTimeModelNotice } from "./one-time-model-notice";
import { registrationInviteDigest } from "./email-code-crypto.mjs";
import {
  issueRegistrationVerification,
  confirmRegistrationVerification,
} from "./registration-email-verification.mjs";
import {
  InactiveInvitation,
  issueInviteVerification,
  confirmInviteVerification,
} from "./invite-verification.mjs";
import {
  renderResetPage,
  renderAdminResetPage,
  renderResetSuccessPage,
  renderResetErrorPage,
} from "./password-reset-pages";
import type { Data } from "../lib/workbench-types";
import {
  assertMaintenanceOpen,
  hasReleaseMaintenance,
  maintenanceSnapshot,
} from "./access/release-maintenance";
import {
  hasSiteMaintenance,
  siteMaintenanceWriteAllowed,
} from "./access/site-maintenance";
import { commitSiteWrites } from "./access/site-writes";
import { ReleaseMaintenanceError } from "../lib/access/release-maintenance";
import {
  accountLifecycleEnabled,
  accountLifecycleState,
} from "./access/account-lifecycle";
import {
  assertAccessReadActive,
  lifecycleFromRow,
  rememberAccountAuthorityRow,
  sessionAuthorityLifecycleSql,
  sessionAuthoritySql,
} from "./access/grants";
import { inflightReadOn } from "./access/inflight-read";
import { passwordResetAuthority } from "./access/password-reset-authority";
import {
  readLegacyOwnerBinding,
  resolveLegacyOwnerLogin,
  legacyOwnerBindingChecks,
} from "./access/legacy-owner";
import { normalizeUsername } from "../lib/access/username";
import {
  accountDisplayNames,
  accountRegistrationNames,
} from "./access/account-names";
import { historyApi, HistoryInputError } from "../lib/history.mjs";
import { inspectArchiveSchema } from "../lib/archive-schema.mjs";
import {
  findOwnTask,
  readOwnTaskDetail,
  TaskDetailInputError,
} from "./task-details";

// Only the configured 1.1 server assembly enables this policy. Historical
// isolated component fixtures can still exercise their old lower-level code;
// neither request fields nor environment variables can disable production rules.
const nativeAccountPolicy = new WeakSet<object>();
export function configureNativeAccountPolicy(db: D1Database) {
  nativeAccountPolicy.add(db);
}
export const hasNativeAccountPolicy = (db: D1Database) =>
  nativeAccountPolicy.has(db);

// Explicit production accounts and an independent isolated local preview.
export type AccountEnv = {
  LOGIN_PUBLIC_ASSETS?: readonly string[];
  DB: D1Database;
  MODEL_PROVIDER?: string;
  OPENAI_MODEL_REVIEW_ID?: string;
  OPENAI_REVIEW_SOURCE_REVISION?: string;
  ACCOUNTS_ENABLED?: string;
  REGISTRATION_PASSWORD_HASH?: string;
  ACCOUNT_PREVIEW?: string;
  ACCOUNT_PREVIEW_HTTP_ORIGIN?: string;
  LOGIN_PASSWORD_HASH?: string;
  PREVIEW_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
  STAGE2_ACCESS_ENABLED?: string;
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
  EMAIL_VERIFICATION_PREVIEW?: string;
};
export type Identity = {
  id: string;
  username: string;
  role: "user" | "admin" | "preview";
  token: string;
  legacy: boolean;
  usernameNormalized?: string;
};
type ObservedAuthorityRow = Parameters<typeof rememberAccountAuthorityRow>[2];
const observedAuthority = new WeakMap<Identity, ObservedAuthorityRow>();
export function identityAuthorityRow(identity: Identity) {
  return observedAuthority.get(identity);
}
type Helpers = {
  readOnlyIdentity?: boolean;
  legacyRole: (r: Request, s: string) => Promise<"admin" | "preview" | null>;
  destination: (v: unknown, o: string) => string;
  waitUntil?: (work: Promise<unknown>) => void;
};
const TTL = 7 * 86400000,
  IDLE = 86400000,
  FORM_TTL = 900000;
const sessionTouches = new WeakMap<object, Map<string, number>>();
function sessionTouchedRecently(db: object, digest: string, now: number) {
  const prev = sessionTouches.get(db)?.get(digest);
  return prev != null && now - prev < 60_000;
}
function markSessionTouched(db: object, digest: string, now: number) {
  let map = sessionTouches.get(db);
  if (!map) {
    map = new Map();
    sessionTouches.set(db, map);
  }
  map.set(digest, now);
}
const encoder = new TextEncoder();
export const isolatedAccountMode = (env: AccountEnv) =>
  env.ACCOUNT_PREVIEW === "isolated-local";
export const accountMode = (env: AccountEnv) =>
  isolatedAccountMode(env) || env.ACCOUNTS_ENABLED === "true";
export const accountJson = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
    },
  });
class AuthError extends Error {
  constructor(
    message: string,
    public status = 400,
    public busy = false,
  ) {
    super(message);
  }
}
class RegistrationFormError extends AuthError {}
class RegistrationGateError extends AuthError {
  constructor() {
    super("内测注册密码不正确", 403);
  }
}
class UsernameTakenError extends AuthError {
  constructor() {
    super("该用户名已被使用", 409);
  }
}
class FormChallengeError extends AuthError {
  constructor() {
    super("页面已过期，请重新打开登录或注册页面", 403);
  }
}
const registrationCharacterMessage =
  "请使用英文、数字或半角符号，不要输入中文、中文标点或全角字符";
const invalidRegistrationCharacters = /[^\x20-\x7E]/;
function validStudentEmail(email: string) {
  const [local, domain, ...extra] = email.split("@");
  return (
    email.length <= 254 &&
    !!local &&
    local.length <= 64 &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+$/.test(local) &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..") &&
    !!domain &&
    extra.length === 0 &&
    domain.includes(".") &&
    domain
      .split(".")
      .every(
        (label) =>
          label.length <= 63 &&
          /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
      )
  );
}
function isUsernameConflict(error: unknown) {
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 4 && error && !seen.has(error); depth++) {
    seen.add(error);
    const message =
      typeof error === "string"
        ? error
        : error instanceof Error
          ? error.message
          : "";
    if (
      /UNIQUE constraint failed:\s*auth_users\.username(?:\s*:\s*SQLITE_CONSTRAINT(?:_UNIQUE)?)?\s*$/i.test(
        message,
      )
    )
      return true;
    error = error instanceof Error ? error.cause : undefined;
  }
  return false;
}
function cookie(request: Request, name: string) {
  const matches = (request.headers.get("Cookie") || "")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.startsWith(name + "="));
  return matches.length === 1 ? matches[0].slice(name.length + 1) : "";
}
function cookiePolicy(env: AccountEnv, request: Request) {
  const url = new URL(request.url);
  // Safari does not accept Secure cookies over HTTP localhost. This opt-in
  // applies only to the launcher's exact loopback origin and isolated D1.
  const local =
    isolatedAccountMode(env) &&
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    env.ACCOUNT_PREVIEW_HTTP_ORIGIN === url.origin;
  return {
    session: local ? "workbench-local" : "__Host-workbench",
    form: local ? "workbench-local-csrf" : "__Host-workbench-csrf",
    attributes: `Path=/; HttpOnly; ${local ? "" : "Secure; "}SameSite=Strict`,
  };
}
const sessionCookie = (
  env: AccountEnv,
  request: Request,
  token: string,
  maxAge = TTL / 1000,
) => {
  const policy = cookiePolicy(env, request);
  return `${policy.session}=${token}; ${policy.attributes}; Max-Age=${maxAge}`;
};
const formCookie = (
  env: AccountEnv,
  request: Request,
  token: string,
  maxAge = FORM_TTL / 1000,
) => {
  const policy = cookiePolicy(env, request);
  return `${policy.form}=${token}; ${policy.attributes}; Max-Age=${maxAge}`;
};
function redirect(
  env: AccountEnv,
  request: Request,
  location: string,
  token: string,
) {
  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      "Set-Cookie": sessionCookie(env, request, token),
      "Cache-Control": "no-store",
    },
  });
}
function sameOrigin(request: Request) {
  const url = new URL(request.url),
    site = request.headers.get("Sec-Fetch-Site");
  return (
    request.headers.get("Origin") === url.origin &&
    (!site || site === "same-origin" || site === "none")
  );
}
export function equalToken(a: string, b: string) {
  return (
    /^[a-f0-9]{64}$/.test(a) &&
    /^[a-f0-9]{64}$/.test(b) &&
    timingSafeEqual(hexToBytes(a), hexToBytes(b))
  );
}
export async function csrfToken(identity: Identity) {
  return tokenHash("csrf:" + identity.token);
}
export async function validAccountCsrf(request: Request, identity: Identity) {
  return equalToken(
    request.headers.get("X-Workbench-CSRF") || "",
    await csrfToken(identity),
  );
}
export async function mutationOrigin(request: Request) {
  if (!sameOrigin(request))
    throw new AuthError("来源不允许，请从工作台重新操作", 403);
}

// Per-IP budgets are generous because classmates on one campus Wi-Fi or mobile
// carrier NAT share a public IP. Per-username budgets (perKey) stay strict and
// are what bounds password guessing; "form" perKey is a site-wide page cap.
const RATE_LIMITS: Record<
  string,
  { windowMs: number; perIp: number; perKeyIp?: number; perKey?: number }
> = {
  register: { windowMs: 3600000, perIp: 30, perKey: 8 },
  // Ordinary logins: 8 guesses per username per IP, 50 per username overall.
  // Locking a classmate out now needs 50 failures from at least 7 IPs.
  login: { windowMs: 900000, perIp: 60, perKeyIp: 8, perKey: 50 },
  // Recovery-admin wrong passwords keep the strict 8 overall; a correct
  // password is checked first (one SHA-256) and only spends "login-verified".
  "login-admin": { windowMs: 900000, perIp: 60, perKeyIp: 8, perKey: 8 },
  "login-verified": { windowMs: 900000, perIp: 60 },
  form: { windowMs: 900000, perIp: 200, perKey: 3000 },
  reset: { windowMs: 900000, perIp: 10, perKey: 5 },
  "reset-admin": { windowMs: 900000, perIp: 20, perKey: 8 },
  "email-issue": { windowMs: 900000, perIp: 30, perKey: 5 },
  "email-guess": { windowMs: 900000, perIp: 30, perKey: 5 },
  "email-bind": { windowMs: 900000, perIp: 30, perKey: 8 },
  "email-invite": { windowMs: 900000, perIp: 30, perKey: 20 },
};
// All budgets are reserved atomically before expensive password verification.
async function prepareReservation(
  env: AccountEnv,
  request: Request,
  scope: string,
  username = "",
  afterFormConsumption = false,
) {
  const ip = request.headers.get("CF-Connecting-IP") || "isolated-local",
    now = Date.now();
  const budget =
    isolatedAccountMode(env) && scope === "login"
      ? { windowMs: 900000, perIp: 500, perKeyIp: 200, perKey: 500 }
      : RATE_LIMITS[scope];
  if (!budget) throw new AuthError("账号服务暂时不可用", 503);
  const window = budget.windowMs,
    key = scope === "form" ? "global" : username;
  const buckets: [string, number][] = [
    [await tokenHash(scope + ":ip:" + ip), budget.perIp],
  ];
  if (budget.perKeyIp !== undefined)
    buckets.push([
      await tokenHash(scope + ":" + key + ":ip:" + ip),
      budget.perKeyIp,
    ]);
  if (budget.perKey !== undefined)
    buckets.push([await tokenHash(scope + ":" + key), budget.perKey]);
  const statement = env.DB.prepare(
    `WITH buckets(id,budget) AS (${buckets.map(() => "SELECT ?,?").join(" UNION ALL ")})
 INSERT INTO auth_rate_limits(id,window_start,attempts)
 SELECT id,?,1 FROM buckets WHERE ${afterFormConsumption ? "changes()=1 AND " : ""}NOT EXISTS(
  SELECT 1 FROM auth_rate_limits a JOIN buckets b ON b.id=a.id WHERE ?-a.window_start<? AND a.attempts>=b.budget)
 ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN ?-window_start>=? THEN 1 ELSE attempts+1 END,
 window_start=CASE WHEN ?-window_start>=? THEN excluded.window_start ELSE window_start END RETURNING id`,
  ).bind(...buckets.flat(), now, now, window, now, window, now, window);
  return { statement, count: buckets.length };
}
function assertReservation(result: D1Result | undefined, count: number) {
  if (!result || result.success !== true || !Array.isArray(result.results))
    throw new AuthError("账号服务暂时不可用", 503);
  if (result.results.length !== count)
    throw new AuthError("尝试次数较多，请稍后再试", 429);
}
async function reserve(
  env: AccountEnv,
  request: Request,
  scope: string,
  username = "",
) {
  const reservation = await prepareReservation(env, request, scope, username);
  assertReservation(await reservation.statement.all(), reservation.count);
}
async function legacyPasswordMatches(
  env: AccountEnv,
  username: string,
  password: string,
) {
  const expected =
    username === "admin"
      ? env.LOGIN_PASSWORD_HASH
      : !hasNativeAccountPolicy(env.DB) && username === "preview"
        ? env.PREVIEW_PASSWORD_HASH
        : undefined;
  return !!expected && equalToken(await tokenHash(password), expected);
}
export async function formBody(request: Request) {
  if (
    request.headers
      .get("Content-Type")
      ?.split(";", 1)[0]
      .trim()
      .toLowerCase() !== "application/x-www-form-urlencoded"
  )
    throw new AuthError("请求格式无效", 415);
  if (Number(request.headers.get("Content-Length")) > 4096)
    throw new AuthError("输入过长", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new AuthError("缺少输入");
  let body = "",
    count = 0;
  const decoder = new TextDecoder();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    count += value.byteLength;
    if (count > 4096) {
      await reader.cancel();
      throw new AuthError("输入过长", 413);
    }
    body += decoder.decode(value, { stream: true });
  }
  body += decoder.decode();
  const fields = new URLSearchParams(body);
  for (const key of new Set(fields.keys()))
    if (fields.getAll(key).length > 1) throw new AuthError("请求格式无效");
  return fields;
}
async function consumeForm(
  env: AccountEnv,
  request: Request,
  form: URLSearchParams,
  loginKey?: string,
) {
  const token = form.get("csrfToken") || "";
  if (!equalToken(token, cookie(request, cookiePolicy(env, request).form)))
    throw new FormChallengeError();
  const consume = env.DB.prepare(
    "DELETE FROM auth_form_tokens WHERE token_hash=? AND expires_at>? RETURNING token_hash",
  ).bind(await tokenHash(token), Date.now());
  // Native login has a known budget before credential verification. Keep
  // DELETE and reservation adjacent so changes() excludes expired/replayed
  // challenges. A rate-limited attempt still consumes its single-use token.
  const budget =
    loginKey === undefined
      ? null
      : await prepareReservation(env, request, "login", loginKey, true);
  const [result, reserved] = budget
    ? await env.DB.batch([consume, budget.statement])
    : [await consume.all()];
  if (!result || result.success !== true || !Array.isArray(result.results))
    throw new AuthError("账号服务暂时不可用", 503);
  if (result.results.length !== 1) throw new FormChallengeError();
  if (budget) assertReservation(reserved, budget.count);
}
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const authHref = (path: string, destination: string) =>
  path +
  (destination === "/" ? "" : "?returnTo=" + encodeURIComponent(destination));
// Generated from the active build. Fetch bytes only, without executing
// modules, sending cookies, or exposing the login URL via the referrer.
function loginAssetWarmup(assets: AccountEnv["LOGIN_PUBLIC_ASSETS"]) {
  if (!Array.isArray(assets)) return "";
  const urls = assets
    .filter(
      (url) =>
        typeof url === "string" &&
        /^\/_next\/static\/(?:chunks\/[\w-]+-[\w-]{8}\.js|css\/[\w-]+\.[\w-]{8}\.css)$/.test(
          url,
        ),
    )
    .slice(0, 8);
  if (!urls.length) return "";
  return `
    form.addEventListener("input",()=>{
      const slow=()=>navigator.connection?.saveData ||
        ["slow-2g","2g","3g"].includes(navigator.connection?.effectiveType);
      const warm=async()=>{
        if(document.hidden||!navigator.onLine||slow())return;
        const urls=${JSON.stringify(urls)};
        const next=async()=>{
          while(urls.length&&!document.hidden&&navigator.onLine&&!slow()){
            try{
              const response=await fetch(urls.shift(),{credentials:'omit',mode:'same-origin',redirect:'error',cache:'force-cache',referrerPolicy:'no-referrer',priority:'low'});
              if(!response.ok)return;
              await response.arrayBuffer();
            }catch{return;}
          }
        };
        await Promise.all([next(),next()]);
      };
      if(typeof requestIdleCallback==='function')requestIdleCallback(warm);
      else setTimeout(warm,200);
    },{once:true});
  `;
}
async function authPage(
  env: AccountEnv,
  request: Request,
  register: boolean,
  destination: string,
  invitation?: { token: string; proof: string; email: string },
  ordinary?: { proof: string; email: string },
) {
  const token = randomToken(),
    pageNonce = randomToken();
  const registrationValidation = register
    ? `const fields=[...form.querySelectorAll('input:not([type=hidden])')],passwordInput=form.querySelector('[name=password]');const invalidCharacters=new RegExp(${JSON.stringify(invalidRegistrationCharacters.source)}),characterMessage=${JSON.stringify(registrationCharacterMessage)},emailIsValid=${validStudentEmail.toString()};const validateField=input=>{if(input.dataset.composing)return;if(input.dataset.rejectedMessage){input.setCustomValidity(input.dataset.rejectedMessage);return;}let message='';if(invalidCharacters.test(input.value))message=characterMessage;else if(input.name==='username'&&input.value&&!/^[A-Za-z0-9_]{5,15}$/.test(input.value))message='用户名须为 5–15 位字母、数字或下划线';else if(input.name==='studentEmail'&&input.value&&!emailIsValid(input.value.trim()))message='请输入有效的学生邮箱';else if(input.name==='password'&&input.value){const length=input.value.length;message=length<8?'密码至少 8 个字符':length>128?'密码最多 128 个字符':'';}else if(input.name==='registrationPassword'&&input.value.length>128)message='内测注册密码最多 128 个字符';else if(input.name==='confirmPassword'&&input.value.length>128)message='确认密码最多 128 个字符';else if(input.name==='confirmPassword'&&input.value&&input.value!==passwordInput.value)message='两次输入的密码须一致';input.setCustomValidity(message);};const validateFields=()=>{fields.forEach(validateField);status.textContent=fields.find(input=>input.validity.customError)?.validationMessage||'';};fields.forEach(input=>{const rejectRaw=text=>{if(!invalidCharacters.test(text))return false;input.dataset.rejectedMessage=characterMessage;input.setCustomValidity(characterMessage);status.textContent=characterMessage;return true;};input.addEventListener('paste',event=>{const text=event.clipboardData?.getData('text/plain');if(text&&rejectRaw(text))event.preventDefault();else delete input.dataset.rejectedMessage;});input.addEventListener('beforeinput',event=>{if(!event.isComposing&&!input.dataset.composing&&event.data&&rejectRaw(event.data))event.preventDefault();});input.addEventListener('compositionstart',()=>{delete input.dataset.rejectedMessage;input.dataset.composing='true';input.setCustomValidity('');});input.addEventListener('compositionend',()=>{delete input.dataset.composing;delete input.dataset.rejectedMessage;validateFields();});input.addEventListener('input',event=>{if(!event.isComposing&&!input.dataset.composing){delete input.dataset.rejectedMessage;validateFields();}});input.addEventListener('blur',validateFields);});`
    : "";
  const now = Date.now();
  const [reservation, digest] = await Promise.all([
    prepareReservation(env, request, "form"),
    tokenHash(token),
  ]);
  // The limit reservation and token issuance share one D1 transaction. If
  // either bucket is exhausted the reservation changes zero rows, so no
  // challenge can be issued. Keep the statements adjacent for changes().
  const [reserved, issued, cleaned] = await env.DB.batch([
    reservation.statement,
    env.DB.prepare(
      "INSERT INTO auth_form_tokens(token_hash,expires_at) SELECT ?,? WHERE changes()=? RETURNING token_hash",
    ).bind(digest, now + FORM_TTL, reservation.count),
    env.DB.prepare(
      "DELETE FROM auth_form_tokens WHERE expires_at<=? AND changes()=1",
    ).bind(now),
  ]);
  assertReservation(reserved, reservation.count);
  if (
    !issued ||
    issued.success !== true ||
    !Array.isArray(issued.results) ||
    issued.results.length !== 1 ||
    !cleaned ||
    cleaned.success !== true
  )
    throw new AuthError("账号服务暂时不可用", 503);
  if (!register && request.headers.get("X-Workbench-Login-Challenge") === "1")
    return new Response(token, {
      headers: {
        "Content-Type": "text/plain;charset=utf-8",
        "Set-Cookie": formCookie(env, request, token),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  // Renew prelogin proof only on a manual login attempt. An expired challenge
  // may be renewed without credentials; an uncertain POST is never replayed.
  return new Response(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${register ? "注册" : "登录"} · SaliStudy</title><style>${authPageStyles}</style></head><body><header class="site-header"><a href="/">SaliStudy</a></header><main><h1>${register ? "创建账号" : "登录"}</h1>${register ? `<p>内测注册。上传内容、题目和作答会按操作交由 ${modelProviderName(env.MODEL_PROVIDER) ?? "未确认的 AI 服务商"} 用于识别、出题和检查。内容仅本人可见，管理员查看会留记录。</p>` : ""}${isolatedAccountMode(env) ? '<p class="notice">未发布的隔离预览</p>' : ""}<form method="post" action="${escape(authHref(register ? "/auth/register" : "/auth/login", destination))}"><input type="hidden" name="csrfToken" value="${token}"><input type="hidden" name="returnTo" value="${escape(destination)}">${register ? '<label for="username">用户名</label><input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="usernameHint" required minlength="5" pattern="[A-Za-z0-9_]{5,15}"><p class="hint" id="usernameHint">5–15 位字母、数字或下划线，不区分大小写</p>' : '<label for="loginEmail">邮箱</label><input id="loginEmail" name="loginEmail" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" maxlength="254" required>'}${register ? `<label for="studentEmail">学校邮箱</label><input id="studentEmail" name="studentEmail" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" aria-describedby="studentEmailHint" ${invitation || ordinary ? `value="${escape((invitation || ordinary)!.email)}" readonly` : ""} required><p class="hint" id="studentEmailHint">请使用 @nottingham.edu.cn 邮箱；持指定邮箱邀请可使用其他邮箱。</p>` : ""}<label for="password">密码</label><input id="password" name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" ${register ? 'aria-describedby="passwordHint"' : ""} required ${register ? 'minlength="8"' : 'maxlength="256"'}>${register ? '<p class="hint" id="passwordHint">至少 8 个字符</p><label for="confirmPassword">确认密码</label><input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" required>' : ""}${register && ordinary ? `<input type="hidden" name="ordinaryProof" value="${escape(ordinary.proof)}"><p>邮箱已验证，请设置账号和密码。</p>` : ""}${register && invitation ? `<input type="hidden" name="registrationInvite" value="${escape(invitation.token)}"><input type="hidden" name="invitationProof" value="${escape(invitation.proof)}"><p>指定邮箱已验证，请设置账号和密码。</p>` : ""}${register ? '<label for="registrationPassword">内测注册密码</label><input id="registrationPassword" name="registrationPassword" type="password" autocomplete="off" required>' : ""}<button>${register ? "创建账号并进入" : "进入工作台"}</button><p id="formStatus" role="status" aria-live="polite"></p></form><footer><a href="${escape(authHref(register ? "/auth/login" : "/auth/register", destination))}">${register ? "已有账号？登录" : "创建内测账号"}</a>${!register ? '<a href="/auth/email-recovery">忘记密码</a>' : ""}</footer></main><script nonce="${pageNonce}">(()=>{const form=document.querySelector('form'),button=form.querySelector('button'),status=document.getElementById('formStatus');let submitted=false,needsFreshForm=false;const label=button.textContent;const restore=message=>{submitted=false;form.removeAttribute('aria-busy');button.disabled=false;button.textContent=label;status.textContent=message;};const refreshChallenge=async()=>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);try{const fresh=await fetch(${register ? "'/auth/login'" : "form.action"},{credentials:'same-origin',cache:'no-store',headers:{'X-Workbench-Login-Challenge':'1'},signal:controller.signal}),body=await fresh.text(),token=fresh.headers.get('Content-Type')?.startsWith('text/plain')?body:new DOMParser().parseFromString(body,'text/html').querySelector('input[name=csrfToken]')?.value;if(!fresh.ok||!/^[a-f0-9]{64}$/.test(token||''))throw Error();form.elements.namedItem('csrfToken').value=token;needsFreshForm=false;}finally{clearTimeout(timer);}};const send=async attempt=>{if(${register ? "needsFreshForm" : "needsFreshForm||attempt===0"}){try{await refreshChallenge();}catch{restore('服务暂时不可用，填写内容仍保留，请稍后再点一次重试。');return;}}${register ? "" : "status.textContent='正在核对邮箱和密码…';"}let response;try{response=await fetch(form.action,{method:'POST',body:new URLSearchParams(new FormData(form)),headers:{Accept:'text/html',...(${register ? "false" : "true"}?{'X-Workbench-Login-Redirect':'1'}:{})},credentials:'same-origin'});}catch{${register ? "needsFreshForm=true;restore('注册结果未确认，请先尝试登录；如仍无法登录，请重新验证邮箱后再试。');" : "needsFreshForm=true;restore('登录结果未确认，填写内容仍保留；请检查网络后再点一次登录。');"}return;}if(response.status===403&&response.headers.get('X-Workbench-Form-Expired')==='1'){needsFreshForm=true;try{await refreshChallenge();restore(${register ? JSON.stringify("注册验证已更新，填写内容仍保留，请再点一次注册。") : JSON.stringify("登录验证已更新，填写内容仍保留，请再点一次登录。")});}catch{restore('暂时无法更新登录验证，填写内容仍保留，请检查网络后再点一次登录。');}return;}if(${register ? "true" : "false"}&&response.status===409&&response.headers.get('X-Workbench-Username-Taken')==='1'){needsFreshForm=true;restore('该用户名已被使用，请更换用户名后重试；邮箱验证仍保留。');return;}if(${register ? "true" : "false"}&&response.status===403&&response.headers.get('X-Workbench-Registration-Gate')==='1'){needsFreshForm=true;restore('内测注册密码不正确，请更正后重试；邮箱验证仍保留。');return;}if(${register ? "true" : "false"}&&response.status===400&&response.headers.get('X-Workbench-Registration-Input')==='1'){const rejected=new DOMParser().parseFromString(await response.text(),'text/html'),message=rejected.querySelector('p[role=alert]')?.textContent||'输入有误，请检查后重试';needsFreshForm=true;restore(message+'；邮箱验证仍保留。');return;}if(response.status===503&&response.headers.get('X-Workbench-Maintenance')==='1'){restore('网站正在维护，填写内容仍保留，请稍后再试。');return;}if(response.headers.get('X-Workbench-Busy')==='1'){if(attempt<3){status.textContent='登录人数较多，正在排队重试（'+(attempt+1)+'/3）…';await new Promise(resolve=>setTimeout(resolve,1500*(attempt+1)));return send(attempt+1);}restore('登录人数较多，请稍后再点一次。');return;}if(response.status===503){needsFreshForm=true;restore('服务暂时不可用，填写内容仍保留，请稍后再点一次重试。');return;}const destination=response.headers.get('X-Workbench-Login-Destination');if(response.ok&&destination){status.textContent='登录成功，正在打开工作台…';window.location.replace(destination);return;}if(response.redirected){window.location.replace(response.url);return;}const page=new DOMParser().parseFromString(await response.text(),'text/html');document.replaceChild(document.adoptNode(page.documentElement),document.documentElement);};${registrationValidation}${register ? "" : loginAssetWarmup(env.LOGIN_PUBLIC_ASSETS)}form.addEventListener('submit',event=>{${register ? "validateFields();if(fields.some(input=>input.dataset.composing)||!form.checkValidity()){event.preventDefault();form.reportValidity();return;}" : ""}if(submitted){event.preventDefault();return;}submitted=true;form.setAttribute('aria-busy','true');button.disabled=true;button.textContent='${register ? "正在创建账号…" : "正在登录…"}';status.textContent='正在验证，请稍候。';if(window.fetch&&window.DOMParser){event.preventDefault();send(0);}});window.addEventListener('pageshow',event=>{if(event.persisted)window.location.reload();});})();</script></body></html>`,
    {
      headers: {
        "Content-Type": "text/html;charset=utf-8",
        "Set-Cookie": formCookie(env, request, token),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${pageNonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );
}
export function emptyAccountData(): Data {
  return {
    today: "",
    end: "",
    week: "未登记",
    readAt: "",
    project: "我的课程空间",
    storageMode: "cloud",
    courses: [],
    questions: [],
    tasks: [],
    sessions: [],
    feedback: [],
    recordings: null,
    cloudSync: null,
    sync: {
      notionReadAt: null,
      notionComplete: true,
      notionTotal: 0,
      localAlignedAt: null,
      recordingsCheckedAt: null,
      liveConfigured: false,
      differences: 0,
    },
  };
}
async function issueSession(
  env: AccountEnv,
  identity: {
    id: string | null;
    role: Identity["role"];
    verifiedHash?: string;
    enrollLegacyOwner?: boolean;
    loginEmail?: string;
  },
  request: Request,
  helpers: Helpers,
  create: D1PreparedStatement[] = [],
  registration = false,
) {
  const token = "v2." + randomToken(),
    now = Date.now(),
    old = cookie(request, cookiePolicy(env, request).session),
    digest = await tokenHash(token);
  // Serialize session issuance with resets. A login that verified an old
  // credential cannot mint a session after that credential has been replaced.
  if (identity.role === "user" && !identity.verifiedHash)
    throw new AuthError("账号服务暂时不可用", 503);
  const insert =
    identity.role === "user"
      ? env.DB.prepare(
          `INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) SELECT ?,id,'user',?,?,? FROM auth_users WHERE id=? AND role='user' AND password_hash=?${accountLifecycleEnabled(env.DB) || hasNativeAccountPolicy(env.DB) ? " AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=auth_users.id AND state!='active')" : ""}${identity.loginEmail ? ` AND LOWER(TRIM(COALESCE((SELECT email FROM verified_account_emails WHERE user_id=auth_users.id),student_email)))=? AND (SELECT COUNT(*) FROM auth_users candidate LEFT JOIN verified_account_emails bound ON bound.user_id=candidate.id WHERE candidate.role='user' AND LOWER(TRIM(COALESCE(bound.email,candidate.student_email)))=?${accountLifecycleEnabled(env.DB) || hasNativeAccountPolicy(env.DB) ? " AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=candidate.id AND state!='active')" : ""})=1` : ""}`,
        ).bind(
          digest,
          now,
          now,
          now + TTL,
          identity.id,
          identity.verifiedHash,
          ...(identity.loginEmail
            ? [identity.loginEmail, identity.loginEmail]
            : []),
        )
      : env.DB.prepare(
          "INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) VALUES(?,?,?,?,?,?)",
        ).bind(digest, identity.id, identity.role, now, now, now + TTL);
  // Reauthentication rotates/revokes the previous browser session atomically.
  // Put insertion first and guard cleanup: a lost CAS returns no cookie and
  // also preserves any previous valid browser session.
  const legacyBinding =
    identity.role === "admin" && identity.enrollLegacyOwner
      ? await readLegacyOwnerBinding(env.DB)
      : null;
  const legacyChecks = legacyBinding
    ? legacyOwnerBindingChecks(env.DB, legacyBinding)
    : [];
  const operations = [
    ...create,
    ...legacyChecks.map((check) =>
      env.DB.prepare(
        `SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE json('legacy-login-binding-conflict') END`,
      ).bind(...check.bindings),
    ),
    insert,
    ...(legacyBinding
      ? [
          env.DB.prepare(
            "INSERT INTO legacy_owner_sessions(token_hash,binding_revision,created_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM auth_sessions WHERE token_hash=? AND user_id IS NULL AND role='admin')",
          ).bind(digest, legacyBinding.bindingRevision, now, digest),
          env.DB.prepare(
            "SELECT CASE WHEN EXISTS(SELECT 1 FROM legacy_owner_sessions WHERE token_hash=? AND binding_revision=?) THEN 1 ELSE json('legacy-login-not-enrolled') END",
          ).bind(digest, legacyBinding.bindingRevision),
        ]
      : []),
    env.DB.prepare(
      "DELETE FROM auth_sessions WHERE (expires_at<=? OR last_seen_at<=?) AND EXISTS(SELECT 1 FROM auth_sessions WHERE token_hash=?)",
    ).bind(now, now - IDLE, digest),
  ];
  if (old.startsWith("v2."))
    operations.push(
      env.DB.prepare(
        "DELETE FROM auth_sessions WHERE token_hash=? AND EXISTS(SELECT 1 FROM auth_sessions WHERE token_hash=?)",
      ).bind(await tokenHash(old), digest),
    );
  else if (
    old &&
    env.SESSION_SECRET &&
    (await helpers.legacyRole(request, env.SESSION_SECRET))
  )
    operations.push(
      env.DB.prepare(
        "INSERT INTO auth_revoked_legacy(token_hash,expires_at) SELECT ?,? WHERE EXISTS(SELECT 1 FROM auth_sessions WHERE token_hash=?) ON CONFLICT(token_hash) DO NOTHING",
      ).bind(await tokenHash(old), Number(old.split(".")[1]) * 1000, digest),
    );
  const result = registration
    ? await commitSiteWrites(env.DB, operations)
    : await env.DB.batch(operations);
  if (result.some((r) => r.success !== true))
    throw new AuthError("账号服务暂时不可用", 503);
  if (Number(result[create.length + legacyChecks.length]?.meta?.changes) !== 1)
    throw new AuthError("用户名或密码不正确", 401);
  return token;
}
async function identify(
  env: AccountEnv,
  request: Request,
  helpers: Helpers,
  options: {
    touchSession?: boolean;
    signal?: AbortSignal;
    readDisplayName?: boolean;
    skipLifecycle?: boolean;
  } = {},
): Promise<Identity | null> {
  // Cancellation applies only to read-only revalidation. Session-touch writes
  // retain their existing acknowledgement semantics.
  const signal = options.touchSession === false ? options.signal : undefined;
  assertAccessReadActive(signal);
  const token = cookie(request, cookiePolicy(env, request).session);
  if (!token) return null;
  if (/^v2\.[a-f0-9]{64}$/.test(token)) {
    const digest = await tokenHash(token);
    assertAccessReadActive(signal);
    const row = await inflightReadOn(env.DB, `auth-session:${digest}`, () =>
      env.DB.prepare(
        accountLifecycleEnabled(env.DB)
          ? sessionAuthorityLifecycleSql
          : sessionAuthoritySql,
      )
        .bind(digest)
        .first<{
          user_id: string | null;
          role: Identity["role"];
          username: string | null;
          user_role: string | null;
          display_username: string | null;
          state_revision: string | null;
          owner_count: number;
          owner_id: string | null;
          owner_revision: string | null;
          grants: string;
          lifecycle_state?: string | null;
          lifecycle_revision?: string | null;
          created_at: number;
          last_seen_at: number;
          expires_at: number;
        }>(),
    );
    assertAccessReadActive(signal);
    const now = Date.now();
    if (
      !row ||
      row.expires_at <= now ||
      row.last_seen_at <= now - IDLE ||
      row.created_at > now ||
      row.expires_at > row.created_at + TTL
    )
      return null;
    if (
      !["admin", "preview", "user"].includes(row.role) ||
      (hasNativeAccountPolicy(env.DB) && row.role === "preview") ||
      (row.role === "user"
        ? !row.user_id || !row.username || row.user_role !== "user"
        : row.user_id !== null)
    )
      return null;
    let touched = false;
    if (
      options.touchSession !== false &&
      row.last_seen_at < now - 60000 &&
      !sessionTouchedRecently(env.DB, digest, now) &&
      (await siteMaintenanceWriteAllowed(env.DB)) &&
      (!hasReleaseMaintenance(env.DB) ||
        (await maintenanceSnapshot(env.DB)).state === "open")
    ) {
      touched = true;
      markSessionTouched(env.DB, digest, now);
      await env.DB.prepare(
        "UPDATE auth_sessions SET last_seen_at=? WHERE token_hash=? AND expires_at>?",
      )
        .bind(now, digest, now)
        .run();
    }
    if (row.role === "user" && options.skipLifecycle !== true) {
      if (hasNativeAccountPolicy(env.DB) && !accountLifecycleEnabled(env.DB)) {
        const lifecycleRow = await env.DB.prepare(
          "SELECT state FROM account_lifecycle WHERE user_id=?",
        )
          .bind(row.user_id)
          .first<{ state: string }>();
        if (lifecycleRow && lifecycleRow.state !== "active") return null;
      }
      // Reuse the lifecycle columns from this session statement only when
      // no intervening touch occurred. Older schema paths retain their check.
      const lifecycle =
        !touched &&
        accountLifecycleEnabled(env.DB) &&
        row.lifecycle_state !== undefined &&
        row.lifecycle_revision !== undefined
          ? lifecycleFromRow(row)
          : await accountLifecycleState(env.DB, row.user_id!, signal);
      assertAccessReadActive(signal);
      if (lifecycle.state !== "active") return null;
    }
    const legacyBinding =
      !hasNativeAccountPolicy(env.DB) && row.role === "admin"
        ? await readLegacyOwnerBinding(env.DB)
        : null;
    assertAccessReadActive(signal);
    let username = legacyBinding ? "Provest" : row.username || row.role;
    if (
      row.role === "user" &&
      env.STAGE2_ACCESS_ENABLED === "true" &&
      options.readDisplayName !== false
    ) {
      // Both session queries already join this user's current profile.
      username = accountDisplayNames(env.DB, {
        accountId: row.user_id!,
        usernameNormalized: username,
        usernameDisplay: row.display_username ?? null,
      }).usernameDisplay!;
    }
    const identity: Identity = {
      id: row.user_id || "legacy:" + row.role,
      username,
      usernameNormalized: legacyBinding ? "provest" : row.username || row.role,
      role: row.role,
      token,
      legacy: false,
    };
    if (row.role === "user" && row.user_id && row.grants != null)
      observedAuthority.set(identity, {
        id: row.user_id,
        username: row.username,
        display_username: row.display_username,
        state_revision: row.state_revision,
        owner_count: row.owner_count,
        owner_id: row.owner_id,
        owner_revision: row.owner_revision,
        grants: row.grants,
        lifecycle_state: row.lifecycle_state,
        lifecycle_revision: row.lifecycle_revision,
      });
    return identity;
  }
  if (!env.SESSION_SECRET) return null;
  const role = await helpers.legacyRole(request, env.SESSION_SECRET);
  assertAccessReadActive(signal);
  // Configured native accounts accept opaque v2 sessions only. Retire all
  // historical signed admin cookies while keeping new admin logins as an
  // unprivileged empty account shell; no shared signing secret is rotated.
  if (!role || hasNativeAccountPolicy(env.DB)) return null;
  const digest = await tokenHash(token);
  assertAccessReadActive(signal);
  const revoked = await env.DB.prepare(
    "SELECT token_hash FROM auth_revoked_legacy WHERE token_hash=?",
  )
    .bind(digest)
    .first();
  assertAccessReadActive(signal);
  if (revoked) return null;
  return { id: "legacy:" + role, username: role, role, token, legacy: true };
}
export function resolveAccountIdentity(
  env: AccountEnv,
  request: Request,
  legacyRole: Helpers["legacyRole"],
  options: {
    touchSession?: boolean;
    signal?: AbortSignal;
    readDisplayName?: boolean;
    skipLifecycle?: boolean;
  } = {},
) {
  return identify(
    env,
    request,
    { legacyRole, destination: () => "/" },
    options,
  );
}
function resetJson(data: unknown, status = 200) {
  const response = accountJson(data, status);
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}
function resetHtml(html: string, nonce = "", status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html;charset=utf-8",
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; ${nonce ? `script-src 'nonce-${nonce}'; ` : ""}connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}
async function resetPage(env: AccountEnv, request: Request) {
  const wantsJson = request.headers.get("Accept")?.includes("application/json");
  if (wantsJson) {
    const origin = request.headers.get("Origin"),
      site = request.headers.get("Sec-Fetch-Site");
    if (
      (origin && origin !== new URL(request.url).origin) ||
      (site && site !== "same-origin" && site !== "none")
    )
      throw new AuthError("来源不允许，请重新打开重置页面", 403);
  }
  // Fail closed until the additive reset migration has been applied.
  const schema = await env.DB.prepare(
    "SELECT token_hash FROM auth_password_reset_tokens LIMIT 0",
  ).all();
  if (schema.success !== true)
    throw new AuthError("重置服务暂时不可用，请稍后重试", 503);
  await reserve(env, request, "form");
  const csrfToken = randomToken(),
    nonce = randomToken(),
    now = Date.now();
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_form_tokens WHERE expires_at<=?").bind(
      now,
    ),
    env.DB.prepare(
      "INSERT INTO auth_form_tokens(token_hash,expires_at) VALUES(?,?)",
    ).bind(await tokenHash(csrfToken), now + FORM_TTL),
  ]);
  if (results.some((r) => r.success !== true))
    throw new AuthError("重置服务暂时不可用，请稍后重试", 503);
  const response = wantsJson
    ? resetJson({ csrfToken })
    : resetHtml(renderResetPage({ csrfToken, nonce }), nonce);
  response.headers.set("Set-Cookie", formCookie(env, request, csrfToken));
  return response;
}
// Availability is controlled by server configuration, never HTTP input.
function emailPage(
  body: string,
  behavior: "issue" | "copy" | false = false,
  notifyVerified = false,
  title = "邮箱验证",
) {
  const nonce = behavior || notifyVerified ? randomToken() : "";
  const script = behavior
    ? `<script nonce="${nonce}">${behavior === "issue" ? emailIssueScript : inviteCopyScript}</script>`
    : "";
  const notification = notifyVerified
    ? `<script nonce="${nonce}">try{const channel=new BroadcastChannel('unnc-workbench-session-v1');channel.postMessage({type:'email-verified'});channel.close()}catch{}</script>`
    : "";
  const response = resetHtml(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · SaliStudy</title><style>${authPageStyles}</style></head><body><header class="site-header"><a href="/">SaliStudy</a></header><main>${body}</main>${script}${notification}</body></html>`,
    nonce,
  );
  // A native HTML form needs its same-origin Origin header for CSRF checks.
  // These forms never place codes or credentials in URLs.
  response.headers.set("Referrer-Policy", "same-origin");
  return response;
}
async function recoveryPage(
  env: AccountEnv,
  request: Request,
  message = "",
  email = "",
) {
  await reserve(env, request, "form");
  const token = randomToken(),
    now = Date.now();
  const result = await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_form_tokens WHERE expires_at<=?").bind(
      now,
    ),
    env.DB.prepare(
      "INSERT INTO auth_form_tokens(token_hash,expires_at) VALUES(?,?)",
    ).bind(await tokenHash(token), now + FORM_TTL),
  ]);
  if (result.some((item) => item.success !== true))
    throw new AuthError("服务暂不可用", 503);
  const response = emailPage(
    `<h1>找回密码</h1><p role="status">${escape(message)}</p>
    <form method="post" action="/auth/email-recovery"><input type="hidden" name="csrfToken" value="${token}">
    <label>已验证邮箱<input type="email" name="email" maxlength="254" value="${escape(email)}" required></label>
    <button name="action" value="issue">请求验证码</button>
    <label>验证码<input name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
    <label>新密码<input type="password" name="password" autocomplete="new-password" maxlength="128"></label>
    <label>确认新密码<input type="password" name="confirmPassword" autocomplete="new-password" maxlength="128"></label>
    <button name="action" value="redeem">设置新密码</button></form><footer><a href="/auth/login">返回登录</a></footer>`,
    "issue",
    false,
    "找回密码",
  );
  response.headers.set("Set-Cookie", formCookie(env, request, token));
  return response;
}
function bindingPage(
  identity: Identity,
  token: string,
  message = "",
  email = "",
  verified = false,
) {
  return emailPage(
    `<h1>验证邮箱</h1><p role="status">${escape(message)}</p>
    <form method="post" action="/auth/email-binding"><input type="hidden" name="csrfToken" value="${token}">
    <label>邮箱<input type="email" name="email" maxlength="254" value="${escape(email)}"></label>
    <label>当前密码<input type="password" name="password" autocomplete="current-password" maxlength="128"></label>
    <button name="action" value="issue">请求验证码</button>
    <label>验证码<input name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
    <button name="action" value="confirm">验证邮箱</button></form><footer><a href="/">返回工作台</a></footer>`,
    "issue",
    verified,
    "验证邮箱",
  );
}
// Invitation verification is completed before the registration form exists.
// Tokens remain in POST bodies/URL fragments, never in query strings or logs.
const invitationMessages = {
  ready: "验证码将发送到邀请人指定的邮箱。",
  incomplete: "邀请链接不完整。请粘贴完整链接或 64 位邀请码。",
  inactive:
    "验证码请求未完成。邀请无效或已失效，请核对链接或联系邀请人重新邀请。",
  accepted: "请求已提交，请查看指定邮箱。若未收到，请检查垃圾邮件。",
  unknown: "发送结果未确认，请先检查指定邮箱，稍后可重试。",
  cooldown: "刚刚已请求过验证码，请先检查指定邮箱。",
  failed: "发送失败，请重新发送验证码。",
  unavailable: "验证码请求未完成，请稍后重试。",
  limited: "尝试次数较多，请稍后再试。",
  incorrect: "验证未完成，请核对验证码或稍后重试。",
};
async function inviteVerificationPage(
  env: AccountEnv,
  request: Request,
  token = "",
  state: keyof typeof invitationMessages = "ready",
  retryAfter = 0,
) {
  await reserve(env, request, "form");
  const csrf = randomToken(),
    now = Date.now();
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_form_tokens WHERE expires_at<=?").bind(
      now,
    ),
    env.DB.prepare(
      "INSERT INTO auth_form_tokens(token_hash,expires_at) VALUES(?,?)",
    ).bind(await tokenHash(csrf), now + FORM_TTL),
  ]);
  if (results.some((result) => result.success !== true))
    throw new AuthError("服务暂时不可用", 503);
  const response = emailPage(
    `<h1>验证邀请邮箱</h1>
    <p id="inviteStatus" role="status" data-state="${state}" data-retry-after="${retryAfter}">${invitationMessages[state]}</p>
    <noscript>请在支持 JavaScript 的浏览器中打开完整邀请链接。</noscript>
    <form class="invite-form" method="post" action="/auth/invitation">
      <input type="hidden" name="csrfToken" value="${csrf}">
      <input type="hidden" name="invitation" value="${escape(token)}">
      <input type="hidden" name="verificationRecoveryKey" value="">
      <div id="inviteRecovery" hidden>
        <label for="invitePaste">邀请链接或邀请码</label>
        <textarea id="invitePaste" rows="3" maxlength="2048" placeholder="粘贴邀请人发来的内容" spellcheck="false" autocapitalize="none" autocomplete="off" aria-describedby="inviteHint"></textarea>
        <p class="hint" id="inviteHint">如果微信里打开的链接不完整，请让邀请人单独复制邀请码发给你。</p>
      </div>
      <div id="inviteActions" hidden>
        <button name="action" value="issue" formnovalidate>向指定邮箱发送验证码</button>
        <label for="inviteCode">验证码</label>
        <input id="inviteCode" name="code" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required placeholder="输入 6 位验证码" autocomplete="one-time-code">
        <button name="action" value="verify">验证后设置密码</button>
      </div>
    </form><footer><a href="/auth/login">返回登录</a></footer>`,
    "issue",
    false,
    "验证邀请邮箱",
  );
  response.headers.set("Set-Cookie", formCookie(env, request, csrf));
  return response;
}
async function invitationRequest(env: AccountEnv, request: Request) {
  const sender = emailSender(env, request);
  if (!sender) return accountJson({ error: "功能不可用" }, 404);
  if (request.method === "GET") return inviteVerificationPage(env, request);
  if (request.method !== "POST")
    return accountJson({ error: "请求方法不允许" }, 405);
  await mutationOrigin(request);
  const form = await formBody(request);
  await consumeForm(env, request, form);
  const token = form.get("invitation") || "";
  if (!/^[a-f0-9]{64}$/.test(token))
    return inviteVerificationPage(env, request, "", "incomplete");
  const action = form.get("action");
  if (action !== "issue" && action !== "verify")
    throw new AuthError("请求格式无效");
  try {
    const key = await registrationInviteDigest(sender.secret, token);
    if (action === "issue") {
      await reserve(env, request, "email-issue", `invite:${key}`);
      const result = await issueInviteVerification(env.DB, {
        ...sender,
        token,
      });
      return inviteVerificationPage(
        env,
        request,
        token,
        result.state,
        result.state === "cooldown"
          ? result.retryAfter
          : result.state === "failed"
            ? 0
            : 60,
      );
    }
    await reserve(env, request, "email-guess", `invite:${key}`);
    const verified = await confirmInviteVerification(env.DB, {
      secret: sender.secret,
      token,
      code: form.get("code") || "",
      recoveryKey: form.get("verificationRecoveryKey") || undefined,
    });
    return authPage(env, request, true, "/", {
      token,
      proof: verified.proof,
      email: verified.email,
    });
  } catch (error) {
    if (error instanceof InactiveInvitation)
      return inviteVerificationPage(env, request, "", "inactive");
    return inviteVerificationPage(
      env,
      request,
      token,
      error instanceof AuthError && error.status === 429
        ? "limited"
        : action === "issue"
          ? "unavailable"
          : "incorrect",
    );
  }
}
async function registrationVerificationPage(
  env: AccountEnv,
  request: Request,
  message = "",
  email = "",
) {
  await reserve(env, request, "form");
  const token = randomToken(),
    now = Date.now();
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_form_tokens WHERE expires_at<=?").bind(
      now,
    ),
    env.DB.prepare(
      "INSERT INTO auth_form_tokens(token_hash,expires_at) VALUES(?,?)",
    ).bind(await tokenHash(token), now + FORM_TTL),
  ]);
  if (results.some((result) => result.success !== true))
    throw new AuthError("服务暂时不可用", 503);
  const response = emailPage(
    `<h1>验证学校邮箱</h1><p>请先验证 @nottingham.edu.cn 邮箱，验证通过后将进入账号设置与内测注册密码步骤。</p><p role="status">${escape(message)}</p><form method="post" action="/auth/registration-verification"><input type="hidden" name="csrfToken" value="${token}"><input type="hidden" name="verificationRecoveryKey" value=""><label>学校邮箱<input type="email" name="email" value="${escape(email)}" maxlength="254" required></label><button name="action" value="issue">请求验证码</button><label>验证码<input name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label><button name="action" value="verify">验证后设置密码</button></form><footer><a href="/auth/login">返回登录</a></footer>`,
    "issue",
    false,
    "内测注册",
  );
  response.headers.set("Set-Cookie", formCookie(env, request, token));
  return response;
}
async function registrationVerificationRequest(
  env: AccountEnv,
  request: Request,
) {
  const sender = emailSender(env, request);
  if (!sender)
    return emailPage(
      '<h1>注册暂不可用</h1><p>邮箱验证暂未开放，请稍后重试。</p><footer><a href="/auth/login">返回登录</a></footer>',
      false,
      false,
      "内测注册",
    );
  if (request.method === "GET")
    return registrationVerificationPage(env, request);
  if (request.method !== "POST")
    return accountJson({ error: "请求方法不允许" }, 405);
  await mutationOrigin(request);
  const form = await formBody(request);
  await consumeForm(env, request, form);
  const email = (form.get("email") || "").trim();
  if (
    !validStudentEmail(email) ||
    email.split("@")[1].toLowerCase() !== "nottingham.edu.cn"
  )
    return registrationVerificationPage(
      env,
      request,
      "请填写 @nottingham.edu.cn 学校邮箱。",
      email.slice(0, 254),
    );
  try {
    if (form.get("action") === "issue") {
      await reserve(
        env,
        request,
        "email-issue",
        `email:${email.toLowerCase()}`,
      );
      const result = await issueRegistrationVerification(env.DB, {
        ...sender,
        email,
      });
      return registrationVerificationPage(
        env,
        request,
        result.state === "unknown"
          ? "发送结果未确认，请先检查邮箱。"
          : "请求已提交，请检查邮箱。",
        email,
      );
    }
    if (form.get("action") === "verify") {
      await reserve(
        env,
        request,
        "email-guess",
        `email:${email.toLowerCase()}`,
      );
      const result = await confirmRegistrationVerification(env.DB, {
        secret: sender.secret,
        email,
        code: form.get("code") || "",
        recoveryKey: form.get("verificationRecoveryKey") || undefined,
      });
      return authPage(env, request, true, "/", undefined, {
        email,
        proof: result.proof,
      });
    }
    throw new AuthError("请求格式无效");
  } catch {
    return registrationVerificationPage(
      env,
      request,
      form.get("action") === "issue"
        ? "验证码请求未完成，请稍后重试。"
        : "验证未完成，请核对信息或稍后重试。",
      email,
    );
  }
}
async function localRecoveryRequest(
  env: AccountEnv,
  request: Request,
  helpers: Helpers,
) {
  const mock = emailSender(env, request);
  if (!mock || !helpers.waitUntil) {
    if (request.method === "GET")
      return emailPage(
        '<h1>找回密码</h1><p>邮箱找回暂时不可用，请联系管理员协助核验身份并恢复账号。</p><footer><a href="/auth/login">返回登录</a></footer>',
        false,
        false,
        "找回密码",
      );
    return accountJson(
      { error: "邮箱找回暂时不可用，请联系管理员协助核验身份" },
      503,
    );
  }
  if (request.method === "GET") return recoveryPage(env, request);
  if (request.method !== "POST")
    return accountJson({ error: "请求方法不允许" }, 405);
  await mutationOrigin(request);
  const form = await formBody(request);
  await consumeForm(env, request, form);
  const rawEmail = (form.get("email") || "").trim().toLowerCase();
  const bounded = rawEmail.length > 0 && rawEmail.length <= 254;
  const email = rawEmail.slice(0, 254);
  const generic =
    "如果邮箱符合找回条件，请查看邮件；也可稍后重试或联系管理员。";
  if (form.get("action") === "issue") {
    let allowed = true;
    try {
      await reserve(env, request, "email-issue", `user-email:${email}`);
      await reserve(env, request, "email-issue", `email:${email}`);
    } catch (error) {
      if (!(error instanceof AuthError) || error.status !== 429) throw error;
      allowed = false;
    }
    if (allowed && bounded)
      helpers.waitUntil(
        issueEmailReset(env.DB, { email, ...mock }).catch(() => {}),
      );
    return recoveryPage(env, request, generic, email);
  }
  if (form.get("action") !== "redeem") throw new AuthError("请求格式无效");
  try {
    await reserve(env, request, "email-guess", `user-email:${email}`);
    await reserve(env, request, "email-guess", `email:${email}`);
    if (!bounded) throw new AuthError("请求格式无效");
    await redeemEmailReset(env.DB, {
      email,
      code: form.get("code") || "",
      password: form.get("password") || "",
      confirmPassword: form.get("confirmPassword") || "",
      secret: mock.secret,
    });
    return emailPage(
      '<h1>密码已更新</h1><p>旧登录会话已退出，请重新登录。</p><footer><a href="/auth/login">返回登录</a></footer>',
      false,
      false,
      "密码已更新",
    );
  } catch {
    return recoveryPage(
      env,
      request,
      "验证未完成或结果未确认；请先尝试使用新密码登录，仍无法登录时再重新申请验证码。",
      email,
    );
  }
}
async function localBindingRequest(
  env: AccountEnv,
  request: Request,
  identity: Identity,
) {
  const mock = emailSender(env, request);
  if (
    !mock ||
    identity.legacy ||
    identity.role !== "user" ||
    !/^v2\.[a-f0-9]{64}$/.test(identity.token)
  )
    return accountJson({ error: "功能不可用" }, 404);
  const token = await csrfToken(identity);
  if (request.method === "GET") return bindingPage(identity, token);
  if (request.method !== "POST")
    return accountJson({ error: "请求方法不允许" }, 405);
  await mutationOrigin(request);
  const form = await formBody(request);
  if (!equalToken(form.get("csrfToken") || "", token))
    throw new AuthError("页面已过期，请重新操作", 403);
  const action = form.get("action"),
    email = (form.get("email") || "").trim(),
    sessionHash = await tokenHash(identity.token);
  try {
    await reserve(env, request, "email-bind", identity.id);
    if (action === "issue") {
      if (!validStudentEmail(email)) throw new AuthError("邮箱格式无效");
      const pendingInvite = await env.DB.prepare(
        `SELECT i.email FROM registration_email_invites i WHERE i.claimed_by=? AND i.verified_at IS NULL`,
      )
        .bind(identity.id)
        .first<{ email: string }>();
      if (
        pendingInvite &&
        pendingInvite.email.toLowerCase() !== email.toLowerCase()
      )
        throw new AuthError("请验证邀请指定的邮箱");
      await reserve(
        env,
        request,
        "email-issue",
        `email:${email.toLowerCase()}`,
      );
      const result = await startEmailBinding(env.DB, {
        userId: identity.id,
        sessionHash,
        email,
        password: form.get("password") || "",
        ...mock,
      });
      return bindingPage(
        identity,
        token,
        result.state === "failed"
          ? "发送失败，请稍后重试。"
          : result.state === "unknown"
            ? "发送结果未确认，请稍后检查邮件或重试。"
            : "请求已提交，请查看邮件。收到验证码后输入验证。",
        email.slice(0, 254),
      );
    }
    if (action === "confirm") {
      await reserve(env, request, "email-guess", `user:${identity.id}`);
      const pending = await env.DB.prepare(
        "SELECT email FROM email_verification_challenges WHERE user_id=? AND purpose='bind-email' AND session_hash=?",
      )
        .bind(identity.id, sessionHash)
        .first<{ email: string }>();
      if (pending)
        await reserve(
          env,
          request,
          "email-guess",
          `email:${pending.email.toLowerCase()}`,
        );
      await confirmEmailBinding(env.DB, {
        userId: identity.id,
        sessionHash,
        code: form.get("code") || "",
        secret: mock.secret,
      });
      return bindingPage(identity, token, "邮箱已验证。", "", true);
    }
    throw new AuthError("请求格式无效");
  } catch {
    return bindingPage(
      identity,
      token,
      action === "issue"
        ? "验证码请求未完成，请核对邮箱和当前密码后重试。"
        : "验证未完成，请核对信息或稍后重试。",
      email.slice(0, 254),
    );
  }
}
async function localInviteRequest(
  env: AccountEnv,
  request: Request,
  identity: Identity,
) {
  const mock = emailSender(env, request);
  if (
    !mock ||
    identity.legacy ||
    identity.role !== "user" ||
    !/^v2\.[a-f0-9]{64}$/.test(identity.token)
  )
    return accountJson({ error: "功能不可用" }, 404);
  const now = Date.now(),
    sessionHash = await tokenHash(identity.token),
    csrf = await csrfToken(identity);
  const ownerSql = `EXISTS(SELECT 1 FROM platform_owner o JOIN auth_users u ON u.id=o.user_id JOIN auth_sessions s ON s.user_id=u.id
    WHERE o.singleton=1 AND o.user_id=? AND u.role='user' AND s.role='user' AND s.token_hash=?
      AND s.created_at<=(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
      AND s.expires_at>(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
      AND s.last_seen_at>(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))-86400000
      AND s.expires_at<=s.created_at+604800000)`;
  const ownerArgs = [identity.id, sessionHash] as const;
  if (
    !(await env.DB.prepare(`SELECT 1 AS allowed WHERE ${ownerSql}`)
      .bind(...ownerArgs)
      .first())
  )
    return accountJson({ error: "无权管理邀请" }, 403);
  let issued = "",
    notice = "";
  if (request.method === "POST") {
    await mutationOrigin(request);
    const form = await formBody(request);
    if (!equalToken(form.get("csrfToken") || "", csrf))
      throw new AuthError("页面已过期", 403);
    await reserve(env, request, "email-invite", identity.id);
    const action = form.get("action"),
      eventId = crypto.randomUUID();
    if (action === "issue") {
      const email = (form.get("email") || "").trim().toLowerCase();
      if (!validStudentEmail(email)) throw new AuthError("邮箱格式无效");
      const validDays = form.get("validDays") || "7";
      if (!/^(?:[1-9]|[12][0-9]|30)$/.test(validDays))
        throw new AuthError("邀请有效期须为 1–30 天");
      const id = crypto.randomUUID(),
        raw = randomToken(),
        digest = await registrationInviteDigest(mock.secret, raw);
      const result = await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO registration_email_invites(id,token_hash,email,created_by,created_at,expires_at)
          SELECT ?,?,?,?,?,? WHERE ${ownerSql}`,
        ).bind(
          id,
          digest,
          email,
          identity.id,
          now,
          now + Number(validDays) * 86400000,
          ...ownerArgs,
        ),
        env.DB.prepare(
          `INSERT INTO registration_email_invite_events(id,invite_id,actor_id,action,created_at)
          SELECT ?,id,?,'issued',? FROM registration_email_invites WHERE id=? AND ${ownerSql}`,
        ).bind(eventId, identity.id, now, id, ...ownerArgs),
        env.DB.prepare(
          "SELECT CASE WHEN EXISTS(SELECT 1 FROM registration_email_invite_events WHERE id=? AND invite_id=? AND action='issued') THEN 1 ELSE json('invite-not-issued') END",
        ).bind(eventId, id),
      ]);
      if (
        result.some((r) => r.success !== true) ||
        Number(result[0]?.meta?.changes) !== 1
      )
        throw new AuthError("邀请未创建", 409);
      issued = raw;
      notice = "邀请已创建，链接仅显示一次。请私发给受邀人。";
    } else if (action === "revoke") {
      const id = form.get("id") || "",
        revision = crypto.randomUUID();
      if (!/^[a-f0-9-]{36}$/i.test(id)) throw new AuthError("邀请无效");
      const result = await env.DB.batch([
        env.DB.prepare(
          `UPDATE registration_email_invites SET revoked_at=?,revocation_id=? WHERE id=? AND revoked_at IS NULL AND claimed_by IS NULL AND ${ownerSql}`,
        ).bind(now, revision, id, ...ownerArgs),
        env.DB.prepare(
          `INSERT INTO registration_email_invite_events(id,invite_id,actor_id,action,created_at)
          SELECT ?,id,?,'revoked',? FROM registration_email_invites WHERE id=? AND revocation_id=? AND ${ownerSql}`,
        ).bind(eventId, identity.id, now, id, revision, ...ownerArgs),
        env.DB.prepare(
          "SELECT CASE WHEN EXISTS(SELECT 1 FROM registration_email_invite_events WHERE id=? AND invite_id=? AND action='revoked') THEN 1 ELSE json('invite-not-revoked') END",
        ).bind(eventId, id),
      ]);
      if (
        result.some((r) => r.success !== true) ||
        Number(result[0]?.meta?.changes) !== 1
      )
        throw new AuthError("邀请未撤销", 409);
      notice = "邀请已撤销。";
    } else throw new AuthError("请求格式无效");
  } else if (request.method !== "GET")
    return accountJson({ error: "请求方法不允许" }, 405);
  const rows = await env.DB.prepare(
    `SELECT id,email,expires_at,revoked_at,claimed_at FROM registration_email_invites WHERE ${ownerSql} ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(...ownerArgs)
    .all<{
      id: string;
      email: string;
      expires_at: number;
      revoked_at: number | null;
      claimed_at: number | null;
    }>();
  if (rows.success !== true || !Array.isArray(rows.results))
    throw new AuthError("邀请服务不可用", 503);
  const list = rows.results
    .map(
      (item) =>
        `<li>${escape(item.email)} · ${item.revoked_at ? "已撤销" : item.claimed_at ? "已使用" : item.expires_at <= now ? "已过期" : "待使用"} · 有效期至 ${escape(new Date(item.expires_at).toISOString())}${!item.revoked_at && !item.claimed_at && item.expires_at > now ? `<form method="post"><input type="hidden" name="csrfToken" value="${csrf}"><input type="hidden" name="id" value="${escape(item.id)}"><button name="action" value="revoke">撤销</button></form>` : ""}</li>`,
    )
    .join("");
  const origin = invitationOrigin(
    new URL(request.url).origin,
    isolatedAccountMode(env),
  );
  const share = issued
    ? `<section class="invite-share">
        <label for="inviteLink">邀请链接</label>
        <textarea id="inviteLink" rows="3" readonly wrap="soft" spellcheck="false" autocomplete="off">${escape(origin + "/auth/invitation#invite=" + issued)}</textarea>
        <div class="invite-copy">
          <button type="button" id="copyLink">复制邀请链接</button>
          <button type="button" id="copyToken">复制邀请码</button>
        </div>
        <p class="hint" id="copyStatus" aria-live="polite">微信里链接不完整时，可单独发送邀请码。</p>
      </section>`
    : "";
  return emailPage(
    `<h1>指定邮箱邀请</h1><p role="status">${escape(notice)}</p>${share}
    <form class="invite-form" method="post"><input type="hidden" name="csrfToken" value="${csrf}">
      <label>指定邮箱<input type="email" name="email" required maxlength="254"></label>
      <label>有效期（天）<input type="number" name="validDays" min="1" max="30" value="7" required></label>
      <button name="action" value="issue">创建单次邀请</button>
    </form><ul class="invite-list">${list}</ul><footer><a href="/">返回工作台</a></footer>`,
    issued ? "copy" : false,
    false,
    "指定邮箱邀请",
  );
}
async function adminResetRequest(
  env: AccountEnv,
  request: Request,
  identity: Identity,
) {
  const authority = await passwordResetAuthority(env.DB, identity);
  if (!authority) return resetJson({ error: "此功能仅 provest 可用" }, 403);
  const url = new URL(request.url),
    path = url.pathname;
  if (path === "/auth/accounts") {
    if (request.method !== "GET")
      return resetJson({ error: "请求方法不允许" }, 405);
    const nonce = randomToken();
    return resetHtml(renderAdminResetPage({ nonce }), nonce);
  }
  if (path === "/auth/reset-accounts") {
    if (request.method !== "GET")
      return resetJson({ error: "请求方法不允许" }, 405);
    return resetJson({
      accounts: await listResetAccounts(env.DB, authority),
      csrfToken: await csrfToken(identity),
    });
  }
  if (request.method !== "POST")
    return resetJson({ error: "请求方法不允许" }, 405);
  await mutationOrigin(request);
  if (
    !equalToken(
      request.headers.get("X-Workbench-CSRF") || "",
      await csrfToken(identity),
    )
  )
    throw new AuthError("页面已过期，请重新操作", 403);
  const form = await formBody(request),
    id = form.get("id") || "",
    username = form.get("username") || "";
  if (path === "/auth/reset-links") {
    await reserve(env, request, "reset-admin", id.slice(0, 128));
    return resetJson(
      await issueResetLink(
        env.DB,
        { id, username, origin: url.origin },
        authority,
      ),
    );
  }
  const releaseKdf = await kdfSlot(1);
  try {
    await reserve(env, request, "reset-admin", id.slice(0, 128));
    return resetJson(
      await resetPassword(
        env.DB,
        {
          id,
          username,
          password: form.get("password") || "",
          confirmPassword: form.get("confirmPassword") || "",
        },
        releaseKdf,
        authority,
      ),
    );
  } finally {
    releaseKdf();
  }
}
export async function accountAuth(
  request: Request,
  env: AccountEnv,
  helpers: Helpers,
): Promise<{ response?: Response; identity?: Identity }> {
  const url = new URL(request.url),
    path = url.pathname,
    authPath = ["/auth/login", "/auth/register"].includes(path),
    resetPath = [
      "/auth/reset",
      "/auth/reset/success",
      "/auth/accounts",
      "/auth/reset-accounts",
      "/auth/reset-links",
      "/auth/password-reset",
    ].includes(path),
    resetApiPath = [
      "/auth/reset-accounts",
      "/auth/reset-links",
      "/auth/password-reset",
    ].includes(path);
  let destination = "/";
  // Browser icon discovery must never mint another login nonce in the
  // background, replacing the cookie associated with the visible form.
  if (
    ["GET", "HEAD"].includes(request.method) &&
    [
      "/favicon.ico",
      "/apple-touch-icon.png",
      "/apple-touch-icon-precomposed.png",
    ].includes(path)
  )
    return {
      response: new Response(null, {
        status: 204,
        headers: { "Cache-Control": "no-store" },
      }),
    };
  try {
    // Authentication must remain reachable while the site is maintained, so
    // an owner can sign in to inspect it. This grants no business capability:
    // every later request still resolves its authenticated account authority.
    const maintenanceAuthentication =
      hasSiteMaintenance(env.DB) &&
      (path === "/auth/login" || path === "/auth/logout");
    if (path !== "/auth/me" && !safeShell(path) && !maintenanceAuthentication)
      await assertMaintenanceOpen(env.DB);
    if (path === "/auth/email-recovery")
      return { response: await localRecoveryRequest(env, request, helpers) };
    if (path === "/auth/registration-verification")
      return { response: await registrationVerificationRequest(env, request) };
    if (path === "/auth/invitation")
      return { response: await invitationRequest(env, request) };
    if (path === "/auth/reset" || path === "/auth/reset/success") {
      // Tokens belong only in the URL fragment and POST body. Never echo query
      // strings into errors, redirects, assets or retry links.
      if (url.search) throw new AuthError("重置链接格式无效，请申请新链接");
      if (path.endsWith("/success"))
        return {
          response:
            request.method === "GET"
              ? resetHtml(renderResetSuccessPage())
              : resetJson({ error: "请求方法不允许" }, 405),
        };
      if (request.method === "GET")
        return { response: await resetPage(env, request) };
      if (request.method !== "POST")
        return { response: resetJson({ error: "请求方法不允许" }, 405) };
      await mutationOrigin(request);
      const form = await formBody(request),
        token = form.get("token") || "";
      // Busy queue rejection preserves this form and its reset rate budgets.
      const releaseKdf = await kdfSlot(1);
      try {
        await consumeForm(env, request, form);
        // Both atomic IP and token-digest budgets are reserved before any KDF.
        await reserve(
          env,
          request,
          "reset",
          await tokenHash(token.slice(0, 128)),
        );
        const result = await redeemResetLink(
          env.DB,
          {
            token,
            password: form.get("password") || "",
            confirmPassword: form.get("confirmPassword") || "",
          },
          releaseKdf,
        );
        const response = resetJson(result);
        response.headers.set("Set-Cookie", formCookie(env, request, "", 0));
        // The transaction revoked the target's sessions. This browser may belong
        // to another account, so do not delete its unrelated session or storage.
        return { response };
      } finally {
        releaseKdf();
      }
    }
    if (authPath) {
      destination = helpers.destination(
        url.searchParams.get("returnTo"),
        url.origin,
      );
      if (request.method === "GET" && path.endsWith("register"))
        return {
          response: await registrationVerificationRequest(env, request),
        };
      if (request.method === "GET")
        return {
          response: await authPage(
            env,
            request,
            path.endsWith("register"),
            destination,
          ),
        };
      if (request.method !== "POST")
        return {
          response: accountJson(
            { error: "请求方法不允许", retryUrl: authHref(path, destination) },
            405,
          ),
        };
      await mutationOrigin(request);
      const form = await formBody(request);
      if (form.has("returnTo"))
        destination = helpers.destination(form.get("returnTo"), url.origin);
      const register = path.endsWith("register"),
        username = register
          ? normalizeUsername(form.get("username") || "")
          : "",
        loginEmail = register
          ? ""
          : (form.get("loginEmail") || "").trim().toLowerCase(),
        password = form.get("password") || "",
        legacyAlias =
          !hasNativeAccountPolicy(env.DB) &&
          !register &&
          loginEmail === "provest"
            ? await resolveLegacyOwnerLogin(env.DB, loginEmail)
            : null,
        verifierName = legacyAlias ?? loginEmail,
        legacyRole =
          !hasNativeAccountPolicy(env.DB) &&
          (verifierName === "admin" || verifierName === "preview");
      let loginUser: { id: string; password_hash: string } | null = null;
      if (!register && validStudentEmail(loginEmail)) {
        const candidates = await env.DB.prepare(
          `SELECT u.id,u.password_hash FROM auth_users u LEFT JOIN verified_account_emails e ON e.user_id=u.id WHERE u.role='user' AND LOWER(TRIM(COALESCE(e.email,u.student_email)))=?${accountLifecycleEnabled(env.DB) || hasNativeAccountPolicy(env.DB) ? " AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=u.id AND state!='active')" : ""} LIMIT 2`,
        )
          .bind(loginEmail)
          .all<{ id: string; password_hash: string }>();
        if (!candidates.success || !Array.isArray(candidates.results))
          throw new AuthError("账号服务暂时不可用", 503);
        if (candidates.results.length === 1) loginUser = candidates.results[0];
      }
      const releaseKdf = legacyRole
        ? () => {}
        : await kdfSlot(kdfUnits(loginUser?.password_hash));
      try {
        const nativeLogin = !register && hasNativeAccountPolicy(env.DB);
        await consumeForm(
          env,
          request,
          form,
          nativeLogin ? loginEmail.slice(0, 254) : undefined,
        );
        // The recovery-admin hash is one SHA-256: check before spending budgets
        // so others' wrong guesses can never lock out the correct password.
        const legacyOk =
          legacyRole && !register
            ? await legacyPasswordMatches(env, verifierName, password)
            : false;
        if (!nativeLogin)
          await reserve(
            env,
            request,
            register
              ? "register"
              : legacyOk
                ? "login-verified"
                : legacyRole
                  ? "login-admin"
                  : "login",
            (register ? username : loginEmail).slice(0, 254),
          );
        if (
          (register ? username.length > 32 : loginEmail.length > 254) ||
          password.length > 256 ||
          encoder.encode(password).length > 512
        )
          throw register
            ? new RegistrationFormError("输入过长")
            : new AuthError("输入过长");
        let identity: {
          id: string | null;
          role: Identity["role"];
          verifiedHash?: string;
          enrollLegacyOwner?: boolean;
          loginEmail?: string;
        };
        const create: D1PreparedStatement[] = [];
        if (register) {
          for (const field of [
            "username",
            "studentEmail",
            "password",
            "confirmPassword",
            "registrationPassword",
          ])
            if (invalidRegistrationCharacters.test(form.get(field) || ""))
              throw new RegistrationFormError(registrationCharacterMessage);
          if (!/^[a-f0-9]{64}$/.test(env.REGISTRATION_PASSWORD_HASH || ""))
            throw new AuthError("内测注册暂未开放，请稍后再试", 503);
          const registrationPassword = form.get("registrationPassword") || "";
          if (
            !registrationPassword ||
            registrationPassword.length > 128 ||
            !equalToken(
              await tokenHash(registrationPassword),
              env.REGISTRATION_PASSWORD_HASH!,
            )
          )
            throw new RegistrationGateError();
          if (
            !/^[A-Za-z0-9_]{5,15}$/.test(form.get("username") || "") ||
            [
              "admin",
              "preview",
              "personal",
              "root",
              "system",
              "release_smoke",
            ].includes(username)
          )
            throw new RegistrationFormError("用户名格式无效或已保留");
          if (env.STAGE2_ACCESS_ENABLED === "true") {
            try {
              accountRegistrationNames(env.DB, form.get("username") || "");
            } catch {
              throw new RegistrationFormError("用户名格式无效或已保留");
            }
          }
          const studentEmail = (form.get("studentEmail") || "").trim();
          if (!validStudentEmail(studentEmail))
            throw new AuthError("请输入有效的学生邮箱");
          const registrationMock = emailSender(env, request);
          const mockEnabled = !!registrationMock;
          const invite = mockEnabled
            ? (form.get("registrationInvite") || "").trim()
            : "";
          // The registration domain is exact and applies even while email
          // delivery is disabled. A valid, email-bound invitation is the only
          // exception; its single-use claim is checked in the transaction below.
          if (
            studentEmail.split("@")[1].toLowerCase() !== "nottingham.edu.cn" &&
            !invite
          )
            throw new AuthError(
              "注册须使用 @nottingham.edu.cn 邮箱，其他邮箱需要指定邀请",
            );
          const ordinaryProof = (form.get("ordinaryProof") || "").trim();
          if (
            !invite &&
            (!registrationMock || !/^[a-f0-9]{64}$/.test(ordinaryProof))
          )
            throw new AuthError("请先验证学校邮箱");
          if (invite && ordinaryProof) throw new AuthError("注册验证无效");
          const invitationProof = (form.get("invitationProof") || "").trim();
          if (
            invite &&
            (!/^[a-f0-9]{64}$/.test(invite) ||
              !/^[a-f0-9]{64}$/.test(invitationProof))
          )
            throw new AuthError("请先通过邀请链接验证指定邮箱");
          if (!invite && invitationProof)
            throw new AuthError("邀请无效或已失效");
          if (
            [...password].length < 8 ||
            [...password].length > 128 ||
            password !== form.get("confirmPassword")
          )
            throw new RegistrationFormError(
              "密码须为 8–128 个字符，且两次输入一致",
            );
          // Fast feedback after the registration gate; the NOCASE UNIQUE key is
          // still the final authority when two requests pass this check together.
          if (
            await env.DB.prepare("SELECT id FROM auth_users WHERE username=?")
              .bind(username)
              .first<{ id: string }>()
          )
            throw new UsernameTakenError();
          const hash = await hashPassword(password, releaseKdf),
            id = crypto.randomUUID();
          create.push(
            env.DB.prepare(
              "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,'user',?,?)",
            ).bind(id, username, hash, Date.now(), studentEmail),
            env.DB.prepare(
              "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
            ).bind(id, JSON.stringify(emptyAccountData())),
          );
          if (invite) {
            const digest = await registrationInviteDigest(
                registrationMock!.secret,
                invite,
              ),
              proofDigest = await registrationInviteDigest(
                registrationMock!.secret,
                invitationProof,
              ),
              eventId = crypto.randomUUID(),
              revision = crypto.randomUUID(),
              claimedAt = Date.now();
            const dbNow =
              "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
            create.push(
              env.DB.prepare(
                `UPDATE registration_email_invites SET claimed_by=?,claimed_at=?,verified_at=?,verification_proof_digest=NULL,verification_proof_expires_at=NULL
                WHERE token_hash=? AND email=? COLLATE NOCASE AND revoked_at IS NULL AND claimed_by IS NULL
                AND created_at<=? AND expires_at>MAX(?,${dbNow}) AND verification_proof_digest=? AND verification_proof_expires_at>MAX(?,${dbNow})`,
              ).bind(
                id,
                claimedAt,
                claimedAt,
                digest,
                studentEmail,
                claimedAt,
                claimedAt,
                proofDigest,
                claimedAt,
              ),
              env.DB.prepare(
                `INSERT INTO registration_email_invite_events(id,invite_id,actor_id,action,created_at)
                SELECT ?,id,?,'claimed',? FROM registration_email_invites WHERE token_hash=? AND claimed_by=? AND claimed_at=? AND verified_at=?`,
              ).bind(eventId, id, claimedAt, digest, id, claimedAt, claimedAt),
              env.DB.prepare(
                `INSERT INTO verified_account_emails(user_id,email,revision,verified_at)
                SELECT ?,email,?,? FROM registration_email_invites WHERE token_hash=? AND claimed_by=? AND claimed_at=? AND verified_at=?`,
              ).bind(id, revision, claimedAt, digest, id, claimedAt, claimedAt),
              env.DB.prepare(
                `SELECT CASE WHEN EXISTS(SELECT 1 FROM registration_email_invite_events WHERE id=? AND actor_id=? AND action='claimed')
                AND EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND revision=?)
                THEN 1 ELSE json('invite-claim-conflict') END`,
              ).bind(eventId, id, id, revision),
            );
          }
          if (!invite) {
            const proofDigest = await registrationInviteDigest(
                registrationMock!.secret,
                ordinaryProof,
              ),
              revision = crypto.randomUUID(),
              now = Date.now();
            const dbNow =
              "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
            create.push(
              env.DB.prepare(
                `UPDATE registration_email_challenges SET claimed_user=? WHERE email=? COLLATE NOCASE AND claimed_user IS NULL AND proof_digest=? AND proof_expires_at>MAX(?,${dbNow})`,
              ).bind(id, studentEmail, proofDigest, now),
              env.DB.prepare(
                `INSERT INTO verified_account_emails(user_id,email,revision,verified_at) SELECT ?,email,?,? FROM registration_email_challenges WHERE claimed_user=? AND proof_digest=?`,
              ).bind(id, revision, now, id, proofDigest),
              env.DB.prepare(
                `SELECT CASE WHEN EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND revision=?) THEN 1 ELSE json('registration-verification-conflict') END`,
              ).bind(id, revision),
              env.DB.prepare(
                `DELETE FROM registration_email_challenges WHERE claimed_user=? AND proof_digest=?`,
              ).bind(id, proofDigest),
            );
          }
          if (env.STAGE2_ACCESS_ENABLED === "true")
            create.push(
              env.DB.prepare(
                "INSERT INTO account_profiles(user_id,display_username) VALUES(?,?)",
              ).bind(
                id,
                accountRegistrationNames(env.DB, form.get("username") || "")
                  .usernameDisplay,
              ),
            );
          identity = { id, role: "user", verifiedHash: hash };
        } else if (verifierName === "admin" || verifierName === "preview") {
          if (!legacyOk) throw new AuthError("用户名或密码不正确", 401);
          identity = {
            id: null,
            role: verifierName,
            enrollLegacyOwner:
              legacyAlias === "admin" && loginEmail === "provest",
          };
        } else {
          const user = loginUser;
          // Unknown identities still pay the same KDF cost; no cheap timing oracle.
          const fallback =
            "$scrypt$16384$8$5$" + "0".repeat(32) + "$" + "0".repeat(64);
          const valid = await verifyPassword(
            password,
            user?.password_hash || fallback,
            releaseKdf,
          );
          if (!user || !valid) throw new AuthError("邮箱或密码不正确", 401);
          // Upgrade legacy hashes inside the session batch; the slot already
          // reserves the larger legacy memory, and a concurrent change wins.
          let verifiedHash = user.password_hash;
          if (kdfNeedsUpgrade(user.password_hash)) {
            verifiedHash = await hashPassword(password, releaseKdf);
            create.push(
              env.DB.prepare(
                "UPDATE auth_users SET password_hash=? WHERE id=? AND role='user' AND password_hash=?",
              ).bind(verifiedHash, user.id, user.password_hash),
            );
          }
          identity = { id: user.id, role: "user", verifiedHash, loginEmail };
        }
        // Password verification and any legacy rehash have finished. Do
        // not hold a memory slot while awaiting the guarded D1 commit. The
        // finally block also releases on early errors (release is idempotent).
        releaseKdf();
        try {
          const token = await issueSession(
            env,
            identity,
            request,
            helpers,
            create,
            register,
          );
          const response = redirect(env, request, destination, token);
          // Fetch otherwise follows the 303 and downloads the destination,
          // then navigation downloads it again. Native forms keep the 303.
          if (
            !register &&
            request.headers.get("X-Workbench-Login-Redirect") === "1"
          ) {
            const headers = new Headers(response.headers);
            headers.delete("Location");
            headers.set("X-Workbench-Login-Destination", destination);
            return { response: new Response(null, { status: 200, headers }) };
          }
          return { response };
        } catch (error) {
          if (register && isUsernameConflict(error))
            throw new UsernameTakenError();
          throw error;
        }
      } finally {
        releaseKdf();
      }
    }
    const identity = await identify(env, request, helpers, {
      touchSession: !helpers.readOnlyIdentity,
    });
    // Only the plain public root gets an introduction. Every private deep link,
    // query route, API and mutation keeps the existing authentication boundary.
    if (
      !identity &&
      path === "/" &&
      !url.search &&
      ["GET", "HEAD"].includes(request.method)
    )
      return {
        response: visitorPage(
          request.method === "HEAD",
          modelProviderName(env.MODEL_PROVIDER),
          isLegacyOrigin(url.origin),
        ),
      };
    if (!identity)
      return {
        response:
          path.startsWith("/api/") || path === "/auth/me" || resetApiPath
            ? accountJson({ error: "请先登录工作台" }, 401)
            : new Response(null, {
                status: 303,
                headers: {
                  Location:
                    "/auth/login?returnTo=" +
                    encodeURIComponent(
                      helpers.destination(path + url.search, url.origin),
                    ),
                  "Cache-Control": "no-store",
                },
              }),
      };
    if (
      identity.role === "user" &&
      !identity.legacy &&
      !["/auth/email-binding", "/auth/logout", "/auth/me"].includes(path) &&
      (await hasEmailInvitationSchema(env.DB))
    ) {
      const pending = await env.DB.prepare(
        `SELECT 1 AS pending FROM registration_email_invites i WHERE i.claimed_by=? AND i.verified_at IS NULL`,
      )
        .bind(identity.id)
        .first();
      if (pending)
        return {
          response: path.startsWith("/api/")
            ? accountJson({ error: "请先验证邀请指定的邮箱" }, 403)
            : new Response(null, {
                status: 303,
                headers: {
                  Location: "/auth/email-binding",
                  "Cache-Control": "no-store",
                },
              }),
        };
    }
    if (path === "/auth/model-change-notice")
      return { response: await oneTimeModelNotice(request, env, identity) };
    if (path === "/auth/email-invites")
      return { response: await localInviteRequest(env, request, identity) };
    if (path === "/auth/email-binding")
      return { response: await localBindingRequest(env, request, identity) };
    if (
      [
        "/auth/accounts",
        "/auth/reset-accounts",
        "/auth/reset-links",
        "/auth/password-reset",
      ].includes(path)
    )
      return { response: await adminResetRequest(env, request, identity) };
    if (path === "/auth/me") {
      if (request.method !== "GET")
        return { response: accountJson({ error: "请求方法不允许" }, 405) };
      const sender = !!emailSender(env, request);
      const [resetAuthority, token, email, owner] = await Promise.all([
        passwordResetAuthority(env.DB, identity).catch(() => null),
        csrfToken(identity),
        env.DB.prepare(
          "SELECT email FROM verified_account_emails WHERE user_id=?",
        )
          .bind(identity.id)
          .first<{ email: string }>()
          .then((row) => row?.email ?? null)
          .catch(() => undefined),
        sender && identity.role === "user" && !identity.legacy
          ? env.DB.prepare(
              "SELECT 1 FROM platform_owner WHERE singleton=1 AND user_id=?",
            )
              .bind(identity.id)
              .first()
          : Promise.resolve(null),
      ]);
      return {
        response: accountJson({
          account: {
            id: identity.id,
            username: identity.username,
            role: identity.role,
            canResetPasswords: !!resetAuthority,
            ...(env.STAGE2_ACCESS_ENABLED === "true"
              ? {
                  usernameNormalized:
                    identity.usernameNormalized ?? identity.username,
                  usernameDisplay: identity.username,
                }
              : {}),
          },
          csrfToken: token,
          accountPreview: identity.role === "user",
          modelProvider: modelProviderName(env.MODEL_PROVIDER),
          verifiedEmail: email,
          emailMockAvailable: sender,
          emailInvitesAvailable: Boolean(owner),
        }),
      };
    }
    if (path === "/auth/logout") {
      if (request.method !== "POST")
        return {
          response: accountJson({ error: "请使用工作台退出按钮" }, 405),
        };
      await mutationOrigin(request);
      if (
        !equalToken(
          request.headers.get("X-Workbench-CSRF") || "",
          await csrfToken(identity),
        )
      )
        throw new AuthError("页面已过期，请重新操作", 403);
      if (identity.legacy) {
        const expiry = Number(identity.token.split(".")[1]) * 1000;
        await env.DB.prepare(
          "INSERT INTO auth_revoked_legacy(token_hash,expires_at) VALUES(?,?) ON CONFLICT(token_hash) DO NOTHING",
        )
          .bind(await tokenHash(identity.token), expiry)
          .run();
      } else
        await env.DB.prepare("DELETE FROM auth_sessions WHERE token_hash=?")
          .bind(await tokenHash(identity.token))
          .run();
      const response = redirect(env, request, "/auth/login", "");
      response.headers.set("Set-Cookie", sessionCookie(env, request, "", 0));
      response.headers.append("Set-Cookie", formCookie(env, request, "", 0));
      response.headers.set("Clear-Site-Data", '"cache", "storage"');
      return { response };
    }
    if (path.startsWith("/auth/"))
      return { response: accountJson({ error: "未找到此功能" }, 404) };
    if (identity.role !== "user" && !["GET", "HEAD"].includes(request.method))
      await mutationOrigin(request);
    return { identity };
  } catch (error) {
    if (error instanceof ReleaseMaintenanceError) throw error;
    const knownError =
      error instanceof AuthError ||
      error instanceof AccountCryptoError ||
      error instanceof PasswordResetError;
    const busy = knownError && "busy" in error && error.busy === true;
    const message = knownError
        ? error.message
        : "账号服务暂时不可用，请稍后重试",
      status = knownError ? error.status : 503,
      busyHeaders: Record<string, string> = busy
        ? { "Retry-After": "2", "X-Workbench-Busy": "1" }
        : {};
    // This marker means credentials were not verified and no login committed.
    // The page may renew its challenge, but must wait for another manual submit.
    if (authPath && error instanceof FormChallengeError)
      busyHeaders["X-Workbench-Form-Expired"] = "1";
    if (path === "/auth/register" && error instanceof UsernameTakenError)
      busyHeaders["X-Workbench-Username-Taken"] = "1";
    if (path === "/auth/register" && error instanceof RegistrationGateError)
      busyHeaders["X-Workbench-Registration-Gate"] = "1";
    if (path === "/auth/register" && error instanceof RegistrationFormError)
      busyHeaders["X-Workbench-Registration-Input"] = "1";
    if (resetPath) {
      const response =
        !resetApiPath && request.headers.get("Accept")?.includes("text/html")
          ? resetHtml(renderResetErrorPage(message), "", status)
          : resetJson(
              { error: message, ...(busy ? { busy: true } : {}) },
              status,
            );
      for (const [name, value] of Object.entries(busyHeaders))
        response.headers.set(name, value);
      return { response };
    }
    if (authPath && request.headers.get("Accept")?.includes("text/html")) {
      return {
        response: new Response(
          `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>请重试 · SaliStudy</title><style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#f1f5f2;color:#203b35;font:16px system-ui}main{box-sizing:border-box;width:min(440px,calc(100% - 32px));padding:32px;background:white;border:1px solid #dce6df;border-radius:20px}h1{font-size:24px}p{line-height:1.7}a{display:block;padding:14px;background:#203b35;color:white;border-radius:8px;text-decoration:none;text-align:center}</style></head><body><main><h1>暂时无法${path.endsWith("register") ? "注册" : "登录"}</h1><p role="alert">${escape(message)}</p><p>重新打开页面后再试。你的密码没有保留在页面里。</p><a href="${escape(authHref(path, destination))}">重新打开${path.endsWith("register") ? "注册" : "登录"}页面</a></main></body></html>`,
          {
            status,
            headers: {
              "Content-Type": "text/html;charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy":
                "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
              ...busyHeaders,
            },
          },
        ),
      };
    }
    const response = accountJson(
      {
        error: message,
        ...(authPath ? { retryUrl: authHref(path, destination) } : {}),
        ...(busy ? { busy: true } : {}),
      },
      status,
    );
    for (const [name, value] of Object.entries(busyHeaders))
      response.headers.set(name, value);
    return { response };
  }
}

export function safeShell(path: string) {
  return (
    path === "/" ||
    isAppPage(path) ||
    isPublicPage(path) ||
    isPublicStaticAsset(path)
  );
}
export async function userRequest(
  request: Request,
  env: AccountEnv,
  identity: Identity,
  projectedData?: Data,
): Promise<Response | null> {
  const url = new URL(request.url),
    path = url.pathname;
  // No unknown API, raw asset, alternate role or body ever reaches legacy helpers.
  if (!["GET", "HEAD"].includes(request.method))
    return accountJson({ error: "此账号预览暂未开放写入、批改或同步" }, 403);
  if (path === "/api/local/tasks/detail" && request.method === "GET") {
    try {
      // Native task lists and details must use the same revalidated, owner-
      // scoped projection. Snapshot-only accounts retain their existing path.
      let own = projectedData;
      if (!own) {
        const row = await env.DB.prepare(
          "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
        )
          .bind(identity.id)
          .first<{ payload: string }>();
        if (!row) throw new Error("missing");
        own = JSON.parse(row.payload) as Data;
      }
      if (!Array.isArray(own.tasks)) throw new Error("invalid");
      const task = findOwnTask(own.tasks, url.searchParams.get("id") || "");
      if (!task) return accountJson({ error: "任务不存在或不属于此账号" }, 404);
      return accountJson(
        await readOwnTaskDetail(env.DB, identity.id, task, own.readAt),
      );
    } catch (error) {
      return error instanceof TaskDetailInputError
        ? accountJson({ error: error.message }, 400)
        : accountJson({ error: "此账号任务详情暂时不可用，请稍后重试" }, 503);
    }
  }
  if (
    request.method === "GET" &&
    [
      "/api/local/history",
      "/api/local/history/meta",
      "/api/local/history/session",
      "/api/local/history/question",
      "/api/local/history/capabilities",
    ].includes(path)
  ) {
    const db = {
      all: async (sql: string, values: unknown[]) => {
        const result = await env.DB.prepare(sql)
          .bind(...values)
          .all();
        if (result.success !== true || !Array.isArray(result.results))
          throw new Error("read unavailable");
        return result.results;
      },
      first: async (sql: string, values: unknown[]) =>
        env.DB.prepare(sql)
          .bind(...values)
          .first(),
    };
    try {
      if (path.endsWith("/capabilities"))
        return accountJson(await inspectArchiveSchema(db));
      const result = await historyApi(db, url, true, null, {
        owner: identity.id,
      });
      return accountJson(result, "notFound" in result ? 404 : 200);
    } catch (error) {
      return error instanceof HistoryInputError
        ? accountJson({ error: error.message }, 400)
        : accountJson({ error: "此账号练习历史暂时不可用，请稍后重试" }, 503);
    }
  }
  if (path === "/api/local/tasks/data" && request.method === "GET") {
    try {
      const own =
        projectedData ??
        JSON.parse(
          (
            await env.DB.prepare(
              "SELECT json_object('tasks',json_extract(payload,'$.tasks')) AS payload FROM user_workbench_snapshots WHERE user_id=?",
            )
              .bind(identity.id)
              .first<{ payload: string }>()
          )?.payload ?? "null",
        );
      if (!own || !Array.isArray(own.tasks)) throw Error();
      const shell = emptyAccountData();
      return accountJson({
        tasks: own.tasks,
        taskSync: own.taskSync ?? shell.taskSync,
        sync: own.sync ?? shell.sync,
        account: { id: identity.id, username: identity.username },
        readAt: new Date().toISOString(),
      });
    } catch {
      return accountJson({ error: "此账号任务暂时不可用，请稍后重试" }, 503);
    }
  }
  if (path === "/api/local/data" && request.method === "GET") {
    try {
      const [snapshotResult, filesResult] = await env.DB.batch<{
        payload?: string;
        path?: string;
      }>([
        env.DB.prepare(
          "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
        ).bind(identity.id),
        env.DB.prepare("SELECT path FROM user_files WHERE user_id=?").bind(
          identity.id,
        ),
      ]);
      if (
        snapshotResult?.success !== true ||
        filesResult?.success !== true ||
        !Array.isArray(snapshotResult.results) ||
        snapshotResult.results.length !== 1 ||
        typeof snapshotResult.results[0]?.payload !== "string" ||
        !Array.isArray(filesResult.results) ||
        filesResult.results.some((row) => typeof row.path !== "string")
      )
        throw Error("projection unavailable");
      const own = projectSnapshot(
        JSON.parse(snapshotResult.results[0].payload),
      ) as Data;
      if (
        !Array.isArray(own.courses) ||
        !Array.isArray(own.questions) ||
        !Array.isArray(own.tasks)
      )
        throw Error("invalid");
      const files = { results: filesResult.results as { path: string }[] };
      const allowed = new Set(files.results.map((f) => f.path)),
        now = new Date(),
        today = new Intl.DateTimeFormat("sv-SE", {
          timeZone: "Asia/Shanghai",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(now);
      // Select fields explicitly; never overlay admin state, global caches or sync metadata.
      const data = {
        ...emptyAccountData(),
        courses: own.courses.map((c) => ({
          ...c,
          notion: null,
          files: c.files.filter((f) => allowed.has(f.path)),
        })),
        questions: own.questions,
        tasks: own.tasks,
        today,
        end: new Date(Date.parse(today + "T12:00:00+08:00") + 6 * 86400000)
          .toISOString()
          .slice(0, 10),
        readAt: now.toISOString(),
        userRole: "user",
        account: { id: identity.id, username: identity.username },
        accountPreview: true,
        previewDisabled: ["tasks-write", "practice", "sync"],
      };
      return accountJson(data);
    } catch {
      return accountJson({ error: "此账号资料暂时不可用，请稍后重试" }, 503);
    }
  }
  if (path === "/api/local/file") {
    const file = url.searchParams.get("path") || "";
    if (
      !file ||
      file.length > 1024 ||
      /[\\\x00-\x1f]/.test(file) ||
      file.split("/").some((s) => s === ".." || s === "." || !s)
    )
      return accountJson({ error: "资料不存在" }, 404);
    try {
      const row = await env.DB.prepare(
        "SELECT content_base64,content_type FROM user_files WHERE user_id=? AND path=?",
      )
        .bind(identity.id, file)
        .first<{ content_base64: string; content_type: string }>();
      if (!row) return accountJson({ error: "资料不存在" }, 404);
      if (
        ![
          "text/plain;charset=utf-8",
          "text/markdown;charset=utf-8",
          "application/pdf",
          "image/png",
          "image/jpeg",
        ].includes(row.content_type) ||
        row.content_base64.length > 14000000
      )
        throw new Error("invalid");
      const bytes = Uint8Array.from(atob(row.content_base64), (c) =>
        c.charCodeAt(0),
      );
      let body = bytes,
        status = 200;
      const headers = new Headers({
        "Content-Type": row.content_type,
        "Cache-Control": "private, no-store",
        Vary: "Cookie",
        "X-Content-Type-Options": "nosniff",
        "Accept-Ranges": "bytes",
        "Content-Security-Policy": "sandbox; default-src 'none'",
      });
      const range = request.headers.get("Range");
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        let start = 0,
          end = bytes.length - 1;
        if (!match || (!match[1] && !match[2]))
          return new Response(null, {
            status: 416,
            headers: {
              "Content-Range": `bytes */${bytes.length}`,
              "Cache-Control": "no-store",
            },
          });
        if (match[1]) {
          start = Number(match[1]);
          if (match[2]) end = Math.min(Number(match[2]), end);
        } else start = Math.max(0, bytes.length - Number(match[2]));
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start > end ||
          start >= bytes.length
        )
          return new Response(null, {
            status: 416,
            headers: {
              "Content-Range": `bytes */${bytes.length}`,
              "Cache-Control": "no-store",
            },
          });
        body = bytes.slice(start, end + 1);
        status = 206;
        headers.set("Content-Range", `bytes ${start}-${end}/${bytes.length}`);
      }
      headers.set("Content-Length", String(body.length));
      return revalidatedPrivatePdf(
        request,
        new Response(request.method === "HEAD" ? null : body, {
          status,
          headers,
        }),
        `${identity.id}:${file}`,
      );
    } catch {
      return accountJson({ error: "此账号资料暂时不可用，请稍后重试" }, 503);
    }
  }
  if (path.startsWith("/api/") || !safeShell(path))
    return accountJson({ error: "此账号预览暂未开放这项功能" }, 403);
  return null;
}
