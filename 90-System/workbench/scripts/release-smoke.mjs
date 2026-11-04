// Real HTTP checks only. A missing verified smoke source is a failure, never a
// substitute fixture pass. The first release grades once; later runs opt in.
import { randomUUID } from "node:crypto";
import { productionOrigin, ReleaseOperationError } from "./release-backup.mjs";

import { smokeAccount } from "./release-smoke-account.mjs";
export { smokeAccount, prepareSmokeAccount } from "./release-smoke-account.mjs";
import { prepareSmokeSource } from "./release-smoke-source.mjs";
export { prepareSmokeSource, smokeSourcePdf } from "./release-smoke-source.mjs";
const contractVersion = "unnc-stage2-v1";
// Public, unauthenticated GETs only. No account creation, login, learning
// writes or AI calls; this does not claim an authenticated academic smoke.
export async function readOnlyReleaseSmoke({
  expectedCommit,
  maintenance = true,
  versionOnly = false,
  origin = productionOrigin,
  request = fetch,
}) {
  if (
    !/^[a-f0-9]{40}$/.test(expectedCommit ?? "") ||
    typeof maintenance !== "boolean"
  )
    throw new Error("Invalid read-only smoke identity");
  const get = (pathname) =>
    request(origin + pathname, {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(15000),
    });
  const version = await get("/api/public/app-version");
  if (!version.ok || (await version.json()).commit !== expectedCommit)
    throw new Error("Live build commit does not match the tested release");
  const state = await get("/api/public/maintenance");
  if (!state.ok || (await state.json()).enabled !== maintenance)
    throw new Error("Maintenance setting did not read back");
  if (versionOnly)
    return {
      status: "passed",
      scope: "version-and-maintenance-only",
      account: "not-authenticated",
      academicFlows: "not-run",
      ai: "not-run",
      maintenance,
    };
  const me = await get("/auth/me");
  if (me.status !== 401)
    throw new Error("Anonymous account boundary did not reject access");
  await me.body?.cancel();
  const home = await get("/");
  if (maintenance) {
    if (
      home.status !== 503 ||
      home.headers.get("X-Workbench-Maintenance") !== "1"
    )
      throw new Error("Maintenance homepage did not read back");
  } else if (
    !(
      (home.status === 200 &&
        /text\/html/i.test(home.headers.get("content-type") ?? "")) ||
      (home.status === 303 &&
        /^\/auth\/login(?:\?|$)/.test(home.headers.get("location") ?? ""))
    ) ||
    home.headers.get("X-Workbench-Maintenance") === "1"
  )
    throw new Error("Reopened homepage did not read back");
  await home.body?.cancel();
  return {
    status: "passed",
    scope: "public-read-only",
    account: "not-authenticated",
    academicFlows: "not-run",
    ai: "not-run",
    maintenance,
  };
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
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      credentials.id ?? "",
    ) ||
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
