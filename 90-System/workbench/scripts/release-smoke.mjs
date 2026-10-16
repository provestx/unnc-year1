// Real HTTP checks only. A missing verified smoke source is a failure, never a
// substitute fixture pass. The first release grades once; later runs opt in.
import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "../cloud/account-crypto.mjs";
import {
  productionOrigin,
  requireDispatch,
  ReleaseOperationError,
} from "./release-backup.mjs";

export const smokeAccount = Object.freeze({
  id: "7ec3f346-0888-4f31-9f30-cf8e014ccb59",
  username: "release_smoke",
});
import { prepareSmokeSource } from "./release-smoke-source.mjs";
export { prepareSmokeSource, smokeSourcePdf } from "./release-smoke-source.mjs";
const contractVersion = "unnc-stage2-v1";
export async function prepareSmokeAccount(query) {
  requireDispatch();
  const { id, username } = smokeAccount;
  const existing = await query(
    "SELECT id,username,role FROM auth_users WHERE id=? OR username=?",
    [id, username],
  );
  if (
    existing.results.some(
      (row) =>
        row.id !== id || row.username !== username || row.role !== "user",
    )
  )
    throw new Error(
      "Smoke account name or UUID conflicts; existing accounts were not changed",
    );
  const privileged = await query(
    "SELECT (SELECT count(*) FROM platform_owner WHERE user_id=?) + (SELECT count(*) FROM account_capability_grants WHERE user_id=? AND (capability LIKE 'business:%' OR capability LIKE 'platform:%') AND revoked_at IS NULL) AS count",
    [id, id],
  );
  if (Number(privileged.results[0]?.count) !== 0)
    throw new Error("Smoke account must have no management authority");
  // This credential belongs only to the dedicated test account. Never emit it,
  // write it to a file, or read an existing account's password hash.
  const password = randomBytes(32).toString("base64url");
  const passwordHash = await hashPassword(password);
  await query(
    "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,'user',?,'release-smoke@example.invalid') ON CONFLICT(id) DO UPDATE SET password_hash=excluded.password_hash WHERE auth_users.username=excluded.username AND auth_users.role='user'",
    [id, username, passwordHash, Date.now()],
  );
  await query(
    "INSERT INTO account_profiles(user_id,display_username) VALUES(?,?) ON CONFLICT(user_id) DO NOTHING",
    [id, username],
  );
  const empty = {
    today: "",
    end: "",
    week: "未登记",
    readAt: "",
    project: "发布冒烟专用账号",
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
  await query(
    "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?) ON CONFLICT(user_id) DO NOTHING",
    [id, JSON.stringify(empty)],
  );
  return { ...smokeAccount, password };
}

export async function smokeRelease({
  credentials,
  expectedCommit,
  ai = false,
  origin = productionOrigin,
  request = fetch,
}) {
  if (
    !credentials ||
    credentials.id !== smokeAccount.id ||
    credentials.username !== smokeAccount.username
  )
    throw new Error("Only the dedicated non-admin smoke account is allowed");
  const cookies = new Map();
  let csrf;
  const call = async (pathname, body, form = false) => {
    const multipart = body instanceof FormData;
    const response = await request(origin + pathname, {
      method: body === undefined ? "GET" : "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(90000),
      headers: {
        Cookie: [...cookies]
          .map(([key, value]) => `${key}=${value}`)
          .join("; "),
        Origin: origin,
        "Cache-Control": "no-cache",
        ...(body === undefined
          ? {}
          : {
              ...(multipart
                ? {}
                : {
                    "Content-Type": form
                      ? "application/x-www-form-urlencoded"
                      : "application/json",
                  }),
              "X-Workbench-CSRF": csrf ?? "",
            }),
      },
      body:
        body === undefined
          ? undefined
          : multipart
            ? body
            : form
              ? body.toString()
              : JSON.stringify(body),
    });
    for (const value of response.headers.getSetCookie()) {
      const [pair] = value.split(";");
      const separator = pair.indexOf("=");
      cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    return response;
  };
  const json = async (pathname, body) => {
    const response = await call(pathname, body);
    if (!response.ok)
      throw new ReleaseOperationError(
        `Smoke ${pathname.split("?")[0]} failed: HTTP ${response.status}`,
      );
    return response.json();
  };
  const version = await json("/api/public/app-version");
  if (version.commit !== expectedCommit)
    throw new Error("Live build commit does not match the tested release");
  const login = await call("/auth/login");
  const token = (await login.text()).match(
    /name="csrfToken" value="([^"]+)"/,
  )?.[1];
  if (login.status !== 200 || !token)
    throw new Error("Smoke login form unavailable");
  const loggedIn = await call(
    "/auth/login",
    new URLSearchParams({
      csrfToken: token,
      username: credentials.username,
      password: credentials.password,
      returnTo: "/",
    }),
    true,
  );
  if (![302, 303].includes(loggedIn.status))
    throw new Error(`Smoke login failed: HTTP ${loggedIn.status}`);
  const me = await json("/auth/me");
  if (me.account?.id !== credentials.id || me.account?.role !== "user")
    throw new Error("Smoke session is not the dedicated ordinary account");
  csrf = me.csrfToken;
  const home = await call("/");
  if (home.status !== 200)
    throw new Error(`Smoke homepage failed: HTTP ${home.status}`);
  await home.body?.cancel();
  const authority = await json("/api/local/v2/me");
  if (
    authority.role !== "user" ||
    authority.capabilities?.some(
      (cap) => cap.startsWith("business:") || cap.startsWith("platform:"),
    )
  )
    throw new Error("Smoke account acquired management authority");
  const library = await json("/api/local/v2/materials/mine");
  let set;
  for (const material of library.materials ?? []) {
    const candidate = await json(
      `/api/local/v2/materials/initial-questions?materialVersionId=${encodeURIComponent(material.materialVersionId)}`,
    );
    if (candidate?.questions?.length) {
      set = candidate;
      break;
    }
  }
  if (!set)
    set = await prepareSmokeSource({ json, call, accountId: credentials.id });
  const opened = await json("/api/local/v2/learning/open", {
    contractVersion,
    operationId: randomUUID(),
    source: {
      materialVersionId: set.materialVersionId,
      setId: set.setId,
      setRevision: set.revision,
      questionIds: [set.questions[0].questionId],
    },
  });
  const saved = await json("/api/local/v2/learning/answer", {
    contractVersion,
    operationId: randomUUID(),
    sessionId: opened.receipt.sessionId,
    expectedRevision: opened.receipt.revision,
    questionId: set.questions[0].questionId,
    answer:
      "Opportunity cost is the value of the next best alternative forgone when a scarce resource is used. For an hour spent studying rather than working, the forgone wage is an opportunity cost.",
  });
  const read = await json(
    `/api/local/v2/learning/session?sessionId=${encodeURIComponent(saved.receipt.sessionId)}`,
  );
  if (
    saved.receipt.status !== "saved" ||
    read.session?.ownerId !== credentials.id ||
    read.session?.revision !== saved.receipt.revision ||
    read.session?.answers?.length !== 1
  )
    throw new Error("Smoke saved practice did not read back");
  let usage;
  if (ai) {
    await json("/api/local/v2/learning/grade", {
      contractVersion,
      operationId: randomUUID(),
      sessionId: saved.receipt.sessionId,
      expectedRevision: saved.receipt.revision,
    });
    const graded = await json(
      `/api/local/v2/learning/session?sessionId=${encodeURIComponent(saved.receipt.sessionId)}`,
    );
    if (
      graded.session?.job?.state !== "complete" ||
      !graded.session?.answers?.[0]?.grade
    )
      throw new Error("Real AI smoke did not complete and persist");
    const summary = (remaining) => {
      const fields = ["questions", "dailyCostMicros", "monthlyCostMicros"];
      if (
        !remaining ||
        fields.some(
          (key) => !Number.isSafeInteger(remaining[key]) || remaining[key] < 0,
        )
      )
        throw new Error("Real AI smoke budget did not read back");
      return Object.fromEntries(
        ["day", "month", ...fields].map((key) => [key, remaining[key]]),
      );
    };
    usage = {
      before: summary(read.remaining),
      after: summary(graded.remaining),
    };
    if (
      usage.before.day === usage.after.day &&
      usage.after.questions !== usage.before.questions - 1
    )
      throw new Error("Real AI smoke did not consume exactly one question");
  }
  await json("/auth/logout", {});
  return {
    homepage: 200,
    login: "passed",
    practiceSave: "passed",
    ai: ai ? "passed" : "disabled",
    ...(usage ? { usage } : {}),
  };
}
