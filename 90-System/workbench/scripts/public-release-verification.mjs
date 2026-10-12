const versionPattern = /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;
const commitPattern = /^[a-f0-9]{40}$/;
const validVersion = (value) =>
  typeof value === "string" && versionPattern.test(value);
const validCommit = (value) =>
  typeof value === "string" && commitPattern.test(value);
const transientCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);
class ReleaseSafetyError extends Error {}
const safetyFailure = (message) => new ReleaseSafetyError(message);
const convergenceFailure = () =>
  new Error("线上版本与完整提交SHA未回读到本次发布，待核对部署传播／域名");

export function transientNetworkError(error, signal) {
  if (
    signal.aborted &&
    signal.reason?.name === "TimeoutError" &&
    (error === signal.reason ||
      error?.name === "AbortError" ||
      error?.name === "TimeoutError")
  )
    return true;
  const visited = new Set();
  for (
    let current = error;
    current && !visited.has(current);
    current = current.cause
  ) {
    visited.add(current);
    if (typeof current.code === "string")
      return transientCodes.has(current.code);
    if (current.name === "TimeoutError") return true;
  }
  return false;
}

// Dependencies are injectable for deterministic, entirely synthetic tests.
// Importing this module cannot publish a Worker, read credentials or mutate data.
export async function verifyPublicRelease({
  domain,
  expectedVersion,
  expectedCommit,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => performance.now(),
  log = (message) => console.log(message),
  timeoutMs = 30000,
  retryIntervalMs = 5000,
  requestTimeoutMs = 15000,
} = {}) {
  let releaseOrigin;
  try {
    releaseOrigin = new URL("https://" + domain);
  } catch {
    throw safetyFailure("发布域名格式无效，停止只读验收");
  }
  if (
    releaseOrigin.username ||
    releaseOrigin.password ||
    releaseOrigin.pathname !== "/" ||
    releaseOrigin.search ||
    releaseOrigin.hash
  )
    throw safetyFailure("发布域名格式无效，停止只读验收");
  if (!validVersion(expectedVersion) || !validCommit(expectedCommit))
    throw safetyFailure("缺少本次发布版本或完整提交SHA，停止只读验收");
  if (
    [timeoutMs, retryIntervalMs, requestTimeoutMs].some(
      (value) => !Number.isSafeInteger(value) || value <= 0,
    )
  )
    throw safetyFailure("发布验收时限配置无效，停止");
  const deadline = now() + timeoutMs;
  // The round cap also prevents an injected/nonadvancing clock from looping forever.
  const maxRounds = Math.ceil(timeoutMs / retryIntervalMs) + 1;

  const diagnostic = (route, response, metadata) => {
    const version = response?.headers.get("X-Workbench-Version");
    const commit = response?.headers.get("X-Workbench-Commit");
    const record = {
      endpoint: new URL(route, releaseOrigin).pathname,
      status: response?.status ?? null,
      version: validVersion(version) ? version : null,
      commit: validCommit(commit) ? commit : null,
    };
    if (metadata !== undefined) {
      record.metadataVersion = validVersion(metadata?.version)
        ? metadata.version
        : null;
      record.metadataCommit = validCommit(metadata?.commit)
        ? metadata.commit
        : null;
    }
    log("线上只读版本回读：" + JSON.stringify(record));
  };
  const exactBuild = (response) => {
    const version = response.headers.get("X-Workbench-Version");
    const commit = response.headers.get("X-Workbench-Commit");
    if (!validVersion(version) || !validCommit(commit))
      throw safetyFailure(
        "线上版本响应头缺少有效版本或完整提交SHA，停止只读验收",
      );
    return version === expectedVersion && commit === expectedCommit;
  };
  const request = async (route, inspect) => {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) throw convergenceFailure();
    const signal = AbortSignal.timeout(Math.min(requestTimeoutMs, remaining));
    let response;
    try {
      response = await fetchImpl(new URL(route, releaseOrigin), {
        method: "GET",
        credentials: "omit",
        redirect: "manual",
        cache: "no-store",
        signal,
      });
    } catch (error) {
      if (!transientNetworkError(error, signal))
        throw safetyFailure("线上只读端点请求失败，停止验收");
      diagnostic(route, null);
      return false;
    }
    let reported = false;
    const report = (metadata) => {
      diagnostic(route, response, metadata);
      reported = true;
    };
    try {
      // Inspect safety before checking stale/missing build headers. Body reads use
      // the same request signal and therefore the same remaining total budget.
      const metadata = await inspect(response);
      report(metadata);
      const headersMatch = exactBuild(response);
      return (
        headersMatch &&
        (metadata === undefined ||
          (metadata.version === expectedVersion &&
            metadata.commit === expectedCommit))
      );
    } catch (error) {
      if (!reported) report();
      if (error instanceof ReleaseSafetyError) throw error;
      if (transientNetworkError(error, signal)) {
        return false;
      }
      throw safetyFailure("线上只读端点正文读取失败，停止验收");
    }
  };

  for (let round = 0; round < maxRounds && now() < deadline; round++) {
    let converged = true;
    // Every safety probe is checked before waiting for version convergence.
    // An old metadata/page response cannot postpone a later unsafe response.
    const probe = async (route, inspect) => {
      if (!(await request(route, inspect))) converged = false;
    };
    await probe("/api/public/app-version", async (response) => {
      if (response.status !== 200)
        throw safetyFailure("线上公开版本元数据状态验证失败");
      const metadata = await response.json().catch((error) => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
      if (!validVersion(metadata?.version) || !validCommit(metadata?.commit))
        throw safetyFailure(
          "线上公开版本元数据缺少有效版本或完整提交SHA，停止只读验收",
        );
      return metadata;
    });
    await probe("/auth/login", async (response) => {
      if (response.status !== 200)
        throw safetyFailure("线上登录页与本次构建提交不一致");
    });
    await probe("/auth/register", async (registration) => {
      if (registration.status !== 200)
        throw safetyFailure("线上内测注册表单验证失败");
      const formCookie = registration.headers.get("Set-Cookie") || "";
      if (
        !formCookie.startsWith("__Host-workbench-csrf=") ||
        !formCookie.includes("Secure") ||
        !formCookie.includes("HttpOnly")
      )
        throw safetyFailure("线上注册Cookie验证失败");
      const html = await registration.text();
      if (
        !/name="registrationPassword"[^>]*required/.test(html) ||
        !html.includes('minlength="8"') ||
        html.includes("未发布的隔离预览")
      )
        throw safetyFailure("线上内测注册表单验证失败");
    });
    await probe("/api/local/history/capabilities", async (unauthorized) => {
      if (unauthorized.status !== 401)
        throw safetyFailure("线上个人历史权限验证失败");
    });
    await probe("/auth/reset", async (resetPage) => {
      if (resetPage.status !== 200)
        throw safetyFailure("线上重置页面只读隐私／表单验收失败");
      const resetCookie = resetPage.headers.get("Set-Cookie") || "",
        resetCsp = resetPage.headers.get("Content-Security-Policy") || "",
        secureResetCookie =
          /^__Host-workbench-csrf=[a-f0-9]{64}(?:;|$)/.test(resetCookie) &&
          /;\s*Path=\/(?:;|$)/i.test(resetCookie) &&
          /;\s*HttpOnly(?:;|$)/i.test(resetCookie) &&
          /;\s*Secure(?:;|$)/i.test(resetCookie) &&
          /;\s*SameSite=Strict(?:;|$)/i.test(resetCookie);
      if (
        !secureResetCookie ||
        !resetPage.headers.get("Cache-Control")?.includes("no-store") ||
        resetPage.headers.get("Referrer-Policy") !== "no-referrer" ||
        resetPage.headers.get("X-Robots-Tag") !== "noindex, nofollow" ||
        resetPage.headers.get("X-Content-Type-Options") !== "nosniff" ||
        !resetCsp.includes("default-src 'none'") ||
        !resetCsp.includes("form-action 'self'") ||
        !resetCsp.includes("frame-ancestors 'none'")
      )
        throw safetyFailure("线上重置页面只读隐私／表单验收失败");
      const resetHtml = await resetPage.text(),
        inputs = [...resetHtml.matchAll(/<input\b[^>]*>/gi)].map(
          (match) => match[0],
        ),
        passwordFields = ["password", "confirmPassword"].every((name) =>
          inputs.some(
            (input) =>
              new RegExp(`\\bname=["']${name}["']`, "i").test(input) &&
              /\btype=["']password["']/i.test(input) &&
              /\brequired\b/i.test(input) &&
              /\bminlength=["']8["']/i.test(input) &&
              /\bmaxlength=["']128["']/i.test(input),
          ),
        );
      if (!passwordFields)
        throw safetyFailure("线上重置页面只读隐私／表单验收失败");
    });
    for (const route of [
      "/auth/reset-accounts",
      "/auth/reset-links",
      "/auth/password-reset",
    ]) {
      await probe(route, async (denied) => {
        if (denied.status !== 401 || denied.headers.get("Set-Cookie"))
          throw safetyFailure("线上未登录重置管理接口权限／无账户回显验收失败");
        const body = await denied.json().catch((error) => {
          if (error instanceof SyntaxError) return null;
          throw error;
        });
        if (
          !body ||
          body.error !== "请先登录工作台" ||
          Object.keys(body).length !== 1 ||
          denied.headers.get("Set-Cookie")
        )
          throw safetyFailure("线上未登录重置管理接口权限／无账户回显验收失败");
      });
    }
    const invalidMarker = "synthetic-invalid";
    await probe("/auth/reset?token=" + invalidMarker, async (invalid) => {
      if (invalid.status !== 400)
        throw safetyFailure("线上重置查询参数格式拒绝／无回显验收失败");
      const invalidBody = await invalid.text();
      if (invalidBody.includes(invalidMarker))
        throw safetyFailure("线上重置查询参数格式拒绝／无回显验收失败");
    });
    if (now() >= deadline) throw convergenceFailure();
    if (converged) {
      log(
        "线上只读验证：" +
          expectedVersion +
          "（" +
          expectedCommit +
          "）" +
          "，登录／注册／重置页200、安全Cookie与重置隐私headers、未登录历史／重置管理接口401、查询参数400且无回显",
      );
      return;
    }
    if (round + 1 >= maxRounds) break;
    await sleep(Math.min(retryIntervalMs, Math.max(0, deadline - now())));
  }
  throw convergenceFailure();
}
