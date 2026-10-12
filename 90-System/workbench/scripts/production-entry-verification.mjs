import { transientNetworkError } from "./public-release-verification.mjs";

const assetQueryUrl =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
const assetSelect =
  "SELECT json_extract(payload,'$.fileAssets') AS fileAssets, json_extract(payload,'$.previewAssets') AS previewAssets FROM workbench_snapshot WHERE id='personal'";
const pageRoutes = ["/today", "/tasks", "/courses", "/materials"];
const apiRoutes = [
  "/api/local/tasks/data",
  "/api/local/tasks/status",
  "/api/local/tasks/detail?id=synthetic-readonly",
  "/api/local/tasks/save",
];
const versionPattern = /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;
const commitPattern = /^[a-f0-9]{40}$/;
const validVersion = (value) =>
  typeof value === "string" && versionPattern.test(value);
const validCommit = (value) =>
  typeof value === "string" && commitPattern.test(value);
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
class EntrySafetyError extends Error {}
const stop = (message) => {
  throw new EntrySafetyError("线上任务／资料只读入口验收失败：" + message);
};
const exhausted = () =>
  new Error("线上任务／资料入口版本与完整提交SHA未在时限内收敛");

function withinSignal(action, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    Promise.resolve()
      .then(action)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", aborted));
  });
}

function privateAssetPath(value) {
  if (
    typeof value !== "string" ||
    !value.startsWith("/__private/") ||
    /[\\?#\u0000-\u0020\u007f]/.test(value)
  )
    stop("私有资料URL格式无效");
  let url;
  try {
    url = new URL(value, "https://asset-validation.invalid");
  } catch {
    stop("私有资料URL格式无效");
  }
  if (
    url.origin !== "https://asset-validation.invalid" ||
    url.pathname !== value ||
    value === "/__private/" ||
    value.endsWith("/")
  )
    stop("私有资料URL格式无效");
  for (const segment of value.slice("/__private/".length).split("/")) {
    if (!segment) stop("私有资料URL格式无效");
    let decoded = segment;
    for (let level = 0; level < 4; level++) {
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        stop("私有资料URL格式无效");
      }
      if (
        decoded === "." ||
        decoded === ".." ||
        /[\\/\u0000-\u001f\u007f?#]/.test(decoded)
      )
        stop("私有资料URL格式无效");
      if (!decoded.includes("%")) break;
      if (level === 3) stop("私有资料URL格式无效");
    }
  }
  return value;
}

// Read only the two asset manifests, never private document bytes or file keys.
// The existing deployment credential is used solely against the fixed D1 URL.
export async function readProductionAssetUrls({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const token = env.CLOUDFLARE_API_TOKEN;
  if (typeof token !== "string" || !token.trim())
    stop("既有Cloudflare凭据不可用");
  const signal = AbortSignal.timeout(30000);
  let response, data;
  try {
    response = await withinSignal(
      () =>
        fetchImpl(assetQueryUrl, {
          method: "POST",
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ sql: assetSelect, params: [] }),
          signal,
        }),
      signal,
    );
    if (!response?.ok) stop("资料清单SELECT请求未成功");
    data = await withinSignal(() => response.json(), signal);
  } catch (error) {
    if (error instanceof EntrySafetyError) throw error;
    stop("资料清单SELECT请求或响应无效");
  }
  if (
    !record(data) ||
    data.success !== true ||
    !Array.isArray(data.result) ||
    data.result.length !== 1 ||
    data.result[0]?.success !== true ||
    !Array.isArray(data.result[0].results) ||
    data.result[0].results.length !== 1
  )
    stop("资料清单SELECT未确认唯一结果");
  const row = data.result[0].results[0];
  if (!record(row)) stop("资料清单SELECT行格式无效");
  const urls = new Set();
  for (const field of ["fileAssets", "previewAssets"]) {
    let manifest;
    if (typeof row[field] !== "string") stop("资料清单JSON格式无效");
    try {
      manifest = JSON.parse(row[field]);
    } catch {
      stop("资料清单JSON格式无效");
    }
    if (!record(manifest)) stop("资料清单JSON格式无效");
    for (const asset of Object.values(manifest)) {
      if (!record(asset)) stop("资料清单URL条目无效");
      urls.add(privateAssetPath(asset.url));
    }
  }
  return [...urls];
}

function safeLoginRedirect(location, origin) {
  if (
    typeof location !== "string" ||
    !location ||
    /[\\\u0000-\u0020\u007f]/.test(location)
  )
    return false;
  let target;
  try {
    target = new URL(location, origin);
  } catch {
    return false;
  }
  if (
    target.origin !== origin.origin ||
    target.username ||
    target.password ||
    target.pathname !== "/auth/login" ||
    target.hash
  )
    return false;
  for (const [key, value] of target.searchParams) {
    if (
      key !== "returnTo" ||
      !value.startsWith("/") ||
      value.startsWith("//") ||
      /[\\\u0000-\u001f\u007f]/.test(value)
    )
      return false;
    try {
      const returnTo = new URL(value, origin);
      if (
        returnTo.origin !== origin.origin ||
        returnTo.username ||
        returnTo.password ||
        returnTo.hash
      )
        return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function verifyProductionEntrypoints({
  domain,
  expectedVersion,
  expectedCommit,
  privateAssetUrls = [],
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => performance.now(),
  log = (message) => console.log(message),
  timeoutMs = 30000,
  retryIntervalMs = 5000,
  requestTimeoutMs = 15000,
} = {}) {
  // Snapshot expected identifiers before any await; propagation never changes them.
  const version = expectedVersion,
    commit = expectedCommit;
  let origin;
  try {
    origin = new URL("https://" + domain);
  } catch {
    stop("发布域名格式无效");
  }
  if (
    typeof domain !== "string" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    stop("发布域名格式无效");
  if (!validVersion(version) || !validCommit(commit))
    stop("期望版本或完整提交SHA无效");
  if (
    [timeoutMs, retryIntervalMs, requestTimeoutMs].some(
      (value) => !Number.isSafeInteger(value) || value <= 0,
    )
  )
    stop("验收时限配置无效");
  if (!Array.isArray(privateAssetUrls)) stop("私有资料URL清单无效");
  const assetUrls = [...new Set(privateAssetUrls.map(privateAssetPath))];
  const deadline = now() + timeoutMs,
    maxRounds = Math.ceil(timeoutMs / retryIntervalMs) + 1;
  const diagnostic = (route, response) => {
    const actualVersion = response?.headers.get("X-Workbench-Version"),
      actualCommit = response?.headers.get("X-Workbench-Commit");
    log(
      "线上入口只读回读：" +
        JSON.stringify({
          endpoint: route.startsWith("/__private/")
            ? "/__private/[redacted]"
            : route.split("?")[0],
          status: response?.status ?? null,
          version: validVersion(actualVersion) ? actualVersion : null,
          commit: validCommit(actualCommit) ? actualCommit : null,
        }),
    );
  };
  const request = async (route, method, inspect, stoppedSignal) => {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) throw exhausted();
    const timeoutSignal = AbortSignal.timeout(
      Math.min(requestTimeoutMs, remaining),
    );
    const signal = stoppedSignal
      ? AbortSignal.any([timeoutSignal, stoppedSignal])
      : timeoutSignal;
    let response;
    try {
      response = await withinSignal(
        () =>
          fetchImpl(new URL(route, origin), {
            method,
            credentials: "omit",
            redirect: "manual",
            cache: "no-store",
            signal,
          }),
        signal,
      );
    } catch (error) {
      if (error instanceof EntrySafetyError) throw error;
      diagnostic(route, null);
      if (transientNetworkError(error, signal)) return false;
      stop("只读入口请求失败");
    }
    diagnostic(route, response);
    try {
      // Safety and statuses are checked before considering a stale version.
      if (response.headers.get("Set-Cookie"))
        stop("未登录只读入口意外设置Cookie");
      await inspect(response, signal);
      const actualVersion = response.headers.get("X-Workbench-Version"),
        actualCommit = response.headers.get("X-Workbench-Commit");
      if (!validVersion(actualVersion) || !validCommit(actualCommit))
        stop("入口响应头缺少有效版本或完整提交SHA");
      return actualVersion === version && actualCommit === commit;
    } catch (error) {
      if (error instanceof EntrySafetyError) throw error;
      if (transientNetworkError(error, signal)) return false;
      stop("只读入口响应正文无效");
    }
  };
  for (let round = 0; round < maxRounds && now() < deadline; round++) {
    let converged = true;
    for (const route of pageRoutes) {
      if (
        !(await request(route, "GET", async (response) => {
          if (
            response.status !== 303 ||
            !safeLoginRedirect(response.headers.get("Location"), origin)
          )
            stop("未登录页面未安全重定向至登录页");
        }))
      )
        converged = false;
    }
    for (const route of apiRoutes) {
      if (
        !(await request(route, "GET", async (response, signal) => {
          if (response.status !== 401) stop("未登录任务接口权限状态异常");
          let body;
          try {
            body = await withinSignal(() => response.json(), signal);
          } catch (error) {
            if (error instanceof SyntaxError)
              stop("未登录任务接口响应JSON无效");
            throw error;
          }
          if (
            !record(body) ||
            body.error !== "请先登录工作台" ||
            Object.keys(body).length !== 1
          )
            stop("未登录任务接口意外回显资料");
        }))
      )
        converged = false;
    }
    // Keep at most four HEADs in flight. A fatal result aborts existing requests
    // and prevents new private URLs from entering the queue.
    let index = 0,
      failure;
    const controller = new AbortController();
    const headWorker = async () => {
      while (!controller.signal.aborted && index < assetUrls.length) {
        const route = assetUrls[index++];
        try {
          if (
            !(await request(
              route,
              "HEAD",
              async (response) => {
                if (![303, 401, 403, 404, 405].includes(response.status))
                  stop("私有资料HEAD未拒绝匿名访问");
                if (
                  response.status === 303 &&
                  !safeLoginRedirect(response.headers.get("Location"), origin)
                )
                  stop("私有资料HEAD重定向不安全");
              },
              controller.signal,
            ))
          )
            converged = false;
        } catch (error) {
          if (!failure) failure = error;
          controller.abort(failure);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, assetUrls.length) }, headWorker),
    );
    if (failure) throw failure;
    if (now() >= deadline) throw exhausted();
    if (converged)
      return {
        publicEntryChecks: pageRoutes.length + apiRoutes.length,
        privateAssetHeadChecks: assetUrls.length,
      };
    if (round + 1 >= maxRounds) break;
    await sleep(Math.min(retryIntervalMs, Math.max(0, deadline - now())));
  }
  throw exhausted();
}
