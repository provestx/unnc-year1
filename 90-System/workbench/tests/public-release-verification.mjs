import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyPublicRelease } from "../scripts/public-release-verification.mjs";

const expectedVersion = "1.0";
const expectedCommit = "ab".repeat(20);
const oldHeaders = {
  "X-Workbench-Version": "v0.5.11",
  "X-Workbench-Commit": "cd".repeat(20),
};
const routes = [
  "/api/public/app-version",
  "/auth/login",
  "/auth/register",
  "/api/local/history/capabilities",
  "/auth/reset",
  "/auth/reset-accounts",
  "/auth/reset-links",
  "/auth/password-reset",
  "/auth/reset?token=synthetic-invalid",
];
const secureCookie =
  "__Host-workbench-csrf=" +
  "a".repeat(64) +
  "; Path=/; HttpOnly; Secure; SameSite=Strict";
const registrationHtml =
  '<input name="registrationPassword" required minlength="8">';
const resetHtml =
  '<input name="password" type="password" minlength="8" maxlength="128" required>' +
  '<input name="confirmPassword" type="password" minlength="8" maxlength="128" required>';

function release({
  version = expectedVersion,
  patch = () => ({}),
  config = {},
  frozenClock = false,
} = {}) {
  let elapsed = 0;
  const calls = [],
    logs = [],
    waits = [],
    counts = new Map();
  const options = {
    domain: "release-synthetic.invalid",
    expectedVersion: version,
    expectedCommit,
    now: () => (frozenClock ? 0 : elapsed),
    sleep: async (ms) => {
      waits.push(ms);
      elapsed += ms;
    },
    log: (message) => logs.push(message),
    async fetchImpl(url, request) {
      assert.equal(url.origin, "https://release-synthetic.invalid");
      assert.equal(url.username, "");
      assert.equal(url.password, "");
      assert.equal(request.method, "GET");
      assert.equal(request.credentials, "omit");
      assert.equal(request.redirect, "manual");
      assert.equal(request.cache, "no-store");
      assert.ok(request.signal instanceof AbortSignal);
      assert.equal(request.body, undefined);
      assert.equal(new Headers(request.headers).get("Cookie"), null);
      assert.equal(new Headers(request.headers).get("Authorization"), null);
      const route = url.pathname + url.search;
      assert.ok(routes.includes(route));
      const count = (counts.get(route) || 0) + 1;
      counts.set(route, count);
      calls.push(route);
      const change = patch(route, count, elapsed) || {};
      elapsed += change.elapsedMs || 0;
      if (change.error) throw change.error;
      const headers = new Headers({
        "X-Workbench-Version": version,
        "X-Workbench-Commit": expectedCommit,
      });
      let status = 200,
        body = "synthetic login";
      if (route === routes[0])
        body = JSON.stringify({
          version,
          commit: expectedCommit,
        });
      if (route === "/auth/register") {
        body = registrationHtml;
        // Preserve the original registration Cookie contract (not the stricter reset contract).
        headers.set(
          "Set-Cookie",
          "__Host-workbench-csrf=synthetic; Path=/; HttpOnly; Secure; SameSite=Strict",
        );
      }
      if (route === "/auth/reset") {
        body = resetHtml;
        headers.set("Set-Cookie", secureCookie);
        headers.set("Cache-Control", "private, no-store");
        headers.set("Referrer-Policy", "no-referrer");
        headers.set("X-Robots-Tag", "noindex, nofollow");
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set(
          "Content-Security-Policy",
          "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
        );
      }
      if (route === "/api/local/history/capabilities") {
        status = 401;
        body = "synthetic unauthorized";
      }
      if (
        [
          "/auth/reset-accounts",
          "/auth/reset-links",
          "/auth/password-reset",
        ].includes(route)
      ) {
        status = 401;
        body = JSON.stringify({ error: "请先登录工作台" });
      }
      if (route.includes("?")) {
        status = 400;
        body = JSON.stringify({ error: "重置链接格式无效" });
      }
      for (const [name, value] of Object.entries(change.headers || {})) {
        if (value === null) headers.delete(name);
        else headers.set(name, value);
      }
      const response = new Response(change.body ?? body, {
        status: change.status ?? status,
        headers,
      });
      if (change.bodyDelayMs) {
        const originalText = response.text.bind(response),
          originalJson = response.json.bind(response);
        response.text = async () => {
          await new Promise((resolve) =>
            setTimeout(resolve, change.bodyDelayMs),
          );
          return originalText();
        };
        response.json = async () => {
          await new Promise((resolve) =>
            setTimeout(resolve, change.bodyDelayMs),
          );
          return originalJson();
        };
      }
      if (change.bodyError) {
        response.text = response.json = async () => {
          throw change.bodyError;
        };
      }
      return response;
    },
    ...config,
  };
  return {
    verify: () => verifyPublicRelease(options),
    calls,
    counts,
    logs,
    waits,
    elapsed: () => elapsed,
  };
}

test("directly imported verifier accepts all exact readonly endpoints without waiting", async () => {
  const result = release();
  await result.verify();
  assert.deepEqual(result.calls, routes);
  assert.deepEqual(result.waits, []);
  assert.equal(result.elapsed(), 0);
  const diagnostics = result.logs
    .slice(0, -1)
    .map((value) => JSON.parse(value.slice("线上只读版本回读：".length)));
  assert.equal(diagnostics.length, routes.length);
  assert.deepEqual(
    diagnostics.map(({ endpoint }) => endpoint),
    routes.map((route) => route.split("?")[0]),
  );
  assert.ok(result.logs.at(-1).includes(expectedCommit));
});

test("public verification accepts the 1.1 candidate and preserves historical version compatibility", async () => {
  for (const version of ["1.1", "v0.5.13"]) {
    const result = release({ version });
    await result.verify();
    assert.deepEqual(result.calls, routes);
    assert.equal(result.elapsed(), 0);
  }
});

test("new metadata with old registration headers converges without changing expected SHA", async () => {
  const result = release({
    patch: (route, count) =>
      route === "/auth/register" && count === 1 ? { headers: oldHeaders } : {},
  });
  await result.verify();
  assert.deepEqual(result.calls, [...routes, ...routes]);
  assert.deepEqual(result.waits, [5000]);
  assert.ok(result.logs.at(-1).includes(expectedCommit));
  assert.ok(!result.logs.at(-1).includes(oldHeaders["X-Workbench-Commit"]));
});

for (const endpoint of routes) {
  test(`${endpoint.split("?")[0]} version/SHA convergence uses the same bounded retry`, async () => {
    const result = release({
      patch: (route, count) =>
        route === endpoint && count === 1 ? { headers: oldHeaders } : {},
    });
    await result.verify();
    assert.deepEqual(result.waits, [5000]);
    assert.equal(result.counts.get(endpoint), 2);
  });
}

test("valid old metadata body retries despite new headers", async () => {
  const result = release({
    patch: (route, count) =>
      route === routes[0] && count === 1
        ? {
            body: JSON.stringify({
              version: "v0.5.11",
              commit: "cd".repeat(20),
            }),
          }
        : {},
  });
  await result.verify();
  assert.deepEqual(result.waits, [5000]);
});

test("all old and persistently mixed valid versions fail at the overall deadline", async () => {
  for (const patch of [
    () => ({ headers: oldHeaders }),
    (route, count) =>
      (count % 2 === 1 ? route === "/auth/register" : route === "/auth/reset")
        ? { headers: oldHeaders }
        : {},
  ]) {
    const result = release({ patch });
    await assert.rejects(result.verify(), /完整提交SHA/);
    assert.equal(result.elapsed(), 30000);
    assert.equal(result.calls.length, 6 * routes.length);
    assert.deepEqual(result.waits, Array(6).fill(5000));
  }
});

test("an injected nonadvancing clock still has a finite round cap", async () => {
  const result = release({
    frozenClock: true,
    patch: () => ({ headers: oldHeaders }),
  });
  await assert.rejects(result.verify(), /完整提交SHA/);
  assert.equal(result.calls.length, 7 * routes.length);
  assert.equal(result.waits.length, 6);
});

test("partial final retry interval is capped by the remaining total time", async () => {
  const result = release({
    config: { timeoutMs: 12000, retryIntervalMs: 5000 },
    patch: () => ({ headers: oldHeaders }),
  });
  await assert.rejects(result.verify(), /完整提交SHA/);
  assert.deepEqual(result.waits, [5000, 5000, 2000]);
  assert.equal(result.elapsed(), 12000);
  assert.equal(result.calls.length, 3 * routes.length);
});

test("time spent fetching counts toward the total deadline", async () => {
  const result = release({
    config: { timeoutMs: 10000 },
    patch: () => ({ elapsedMs: 3000, headers: oldHeaders }),
  });
  await assert.rejects(result.verify(), /完整提交SHA/);
  assert.equal(result.calls.length, 4);
  assert.deepEqual(result.waits, []);
});

for (const [route, change, error, index] of [
  [
    "/auth/register",
    { body: '<input name="registrationPassword" minlength="8">' },
    /线上内测注册表单验证失败/,
  ],
  [
    "/auth/register",
    { body: '<input name="registrationPassword" required>' },
    /线上内测注册表单验证失败/,
  ],
  [
    "/auth/register",
    { body: registrationHtml + "未发布的隔离预览" },
    /线上内测注册表单验证失败/,
  ],
  [
    "/auth/register",
    { headers: { "Set-Cookie": "__Host-workbench-csrf=synthetic; Secure" } },
    /线上注册Cookie验证失败/,
  ],
  [
    "/auth/register",
    { headers: { "Set-Cookie": "__Host-workbench-csrf=synthetic; HttpOnly" } },
    /线上注册Cookie验证失败/,
  ],
  [
    "/auth/register",
    { headers: { "Set-Cookie": "workbench-csrf=synthetic; Secure; HttpOnly" } },
    /线上注册Cookie验证失败/,
  ],
  [
    "/api/local/history/capabilities",
    { status: 200 },
    /线上个人历史权限验证失败/,
  ],
  [
    "/auth/reset",
    { headers: { "Cache-Control": "public" } },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset",
    { headers: { "Referrer-Policy": "origin" } },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset",
    { headers: { "X-Robots-Tag": null } },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset",
    { headers: { "X-Content-Type-Options": null } },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset",
    {
      headers: {
        "Content-Security-Policy": "form-action 'self'; frame-ancestors 'none'",
      },
    },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset",
    {
      headers: {
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      },
    },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset",
    {
      headers: {
        "Content-Security-Policy": "default-src 'none'; form-action 'self'",
      },
    },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset",
    { headers: { "Set-Cookie": secureCookie.replace("; Secure", "") } },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset",
    { body: resetHtml.replace('type="password"', 'type="text"') },
    /线上重置页面只读隐私／表单验收失败/,
  ],
  [
    "/auth/reset-accounts",
    {
      body: JSON.stringify({ error: "请先登录工作台", accounts: ["private"] }),
    },
    /线上未登录重置管理接口权限／无账户回显验收失败/,
  ],
  [
    "/auth/reset-links",
    { headers: { "Set-Cookie": secureCookie } },
    /线上未登录重置管理接口权限／无账户回显验收失败/,
  ],
  [
    "/auth/password-reset",
    { body: JSON.stringify({ error: "private-account" }) },
    /线上未登录重置管理接口权限／无账户回显验收失败/,
  ],
  [
    "/auth/reset?token=synthetic-invalid",
    { body: "synthetic-invalid" },
    /线上重置查询参数格式拒绝／无回显验收失败/,
  ],
].map((entry, index) => [...entry, index + 1])) {
  test(`safety failure case ${index} stops immediately even with stale headers`, async () => {
    const result = release({
      patch: (path) => ({
        headers: oldHeaders,
        ...(path === route ? change : {}),
        ...(path === route
          ? { headers: { ...oldHeaders, ...change.headers } }
          : {}),
      }),
    });
    await assert.rejects(result.verify(), error);
    assert.deepEqual(result.waits, []);
    assert.equal(result.elapsed(), 0);
    assert.equal(result.calls.at(-1), route);
  });
}

test("every unexpected HTTP status fails immediately rather than retrying", async () => {
  for (const endpoint of routes) {
    const result = release({
      patch: (route) => ({
        headers: oldHeaders,
        ...(route === endpoint ? { status: 503 } : {}),
      }),
    });
    await assert.rejects(result.verify(), /线上/);
    assert.deepEqual(result.waits, []);
    assert.equal(result.calls.at(-1), endpoint);
  }
});

test("security headers are checked before a failing body stream can cause a retry", async () => {
  const bodyError = new TypeError("fetch failed", {
    cause: Object.assign(new Error("synthetic"), { code: "ECONNRESET" }),
  });
  for (const [endpoint, headers] of [
    ["/auth/register", { "Set-Cookie": null }],
    ["/auth/reset", { "Set-Cookie": null }],
    ["/auth/reset", { "Content-Security-Policy": null }],
    ["/auth/reset-links", { "Set-Cookie": secureCookie }],
  ]) {
    const result = release({
      patch: (route) =>
        route === endpoint
          ? { headers: { ...oldHeaders, ...headers }, bodyError }
          : {},
    });
    await assert.rejects(result.verify(), /线上.*(Cookie|隐私|权限)/);
    assert.deepEqual(result.waits, []);
  }
});

test("missing/malformed headers and metadata cannot be treated as old versions", async () => {
  for (const change of [
    { headers: { "X-Workbench-Version": null } },
    { headers: { "X-Workbench-Version": "synthetic-private" } },
    { headers: { "X-Workbench-Commit": expectedCommit.slice(0, 7) } },
    { body: JSON.stringify({ version: expectedVersion }) },
    {
      body: JSON.stringify({
        version: expectedVersion,
        commit: expectedCommit.slice(0, 7),
      }),
    },
    {
      body: JSON.stringify({
        version: [expectedVersion],
        commit: expectedCommit,
      }),
    },
    { body: "not-json" },
  ]) {
    const result = release({
      patch: (route) => (route === routes[0] ? change : {}),
    });
    await assert.rejects(result.verify(), /完整提交SHA/);
    assert.deepEqual(result.waits, []);
    assert.deepEqual(result.calls, [routes[0]]);
  }
});

test("allowlisted temporary fetch and body errors retry without logging error contents", async () => {
  for (const change of [
    {
      error: new TypeError("private-error", {
        cause: Object.assign(new Error("private-cause"), {
          code: "ECONNRESET",
        }),
      }),
    },
    { error: new DOMException("private-timeout", "TimeoutError") },
    {
      bodyError: new TypeError("private-error", {
        cause: Object.assign(new Error("private-cause"), {
          code: "UND_ERR_BODY_TIMEOUT",
        }),
      }),
    },
  ]) {
    const result = release({
      patch: (route, count) =>
        route === "/auth/register" && count === 1 ? change : {},
    });
    await result.verify();
    assert.deepEqual(result.waits, [5000]);
    assert.ok(!result.logs.join("\n").includes("private-"));
  }
});

test("network failures do not defer safety failures on another endpoint", async () => {
  const result = release({
    patch: (route) =>
      route === routes[0]
        ? { error: new DOMException("private-timeout", "TimeoutError") }
        : route === "/auth/register"
          ? { headers: { ...oldHeaders, "Set-Cookie": null } }
          : {},
  });
  await assert.rejects(result.verify(), /线上注册Cookie验证失败/);
  assert.deepEqual(result.waits, []);
  assert.equal(result.calls.at(-1), "/auth/register");
});

test("a safety assertion remains fatal when the request timeout races the body read", async () => {
  const result = release({
    config: { requestTimeoutMs: 1 },
    patch: (route) =>
      route === "/auth/register"
        ? {
            headers: oldHeaders,
            body: '<input name="registrationPassword" minlength="8">',
            bodyDelayMs: 5,
          }
        : {},
  });
  await assert.rejects(result.verify(), /线上内测注册表单验证失败/);
  assert.deepEqual(result.waits, []);
  assert.equal(result.calls.at(-1), "/auth/register");
});

test("unknown body errors are redacted and never retried", async () => {
  const result = release({
    patch: (route) =>
      route === "/auth/register"
        ? { bodyError: new Error("synthetic-private-body-do-not-log") }
        : {},
  });
  await assert.rejects(
    result.verify(),
    (error) =>
      /正文读取失败/.test(error.message) &&
      !error.message.includes("synthetic-private"),
  );
  assert.deepEqual(result.waits, []);
  assert.ok(!result.logs.join("\n").includes("synthetic-private"));
});

test("unknown, TLS and programming errors stop immediately and redact their messages", async () => {
  for (const error of [
    new TypeError("private-programming-error"),
    new Error("private-error"),
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("private-certificate"), {
        code: "ERR_TLS_CERT_ALTNAME_INVALID",
      }),
    }),
  ]) {
    const result = release({ patch: () => ({ error }) });
    await assert.rejects(
      result.verify(),
      (value) =>
        /只读端点请求失败/.test(value.message) &&
        !value.message.includes("private-"),
    );
    assert.deepEqual(result.waits, []);
    assert.deepEqual(result.calls, [routes[0]]);
    assert.deepEqual(result.logs, []);
  }
});

test("diagnostics log only fixed endpoints, status and validated public version/SHA", async () => {
  const privateMarker = "synthetic-private-do-not-log";
  const result = release({
    patch: (route) =>
      route === "/auth/register"
        ? {
            body: registrationHtml + privateMarker,
            headers: {
              "Set-Cookie":
                "__Host-workbench-csrf=" + privateMarker + "; Secure; HttpOnly",
            },
          }
        : {},
  });
  await result.verify();
  assert.ok(!result.logs.join("\n").includes(privateMarker));
  assert.ok(!result.logs.join("\n").includes("token="));
  for (const message of result.logs.slice(0, -1)) {
    const record = JSON.parse(message.slice("线上只读版本回读：".length));
    assert.ok(
      Object.keys(record).every((key) =>
        [
          "endpoint",
          "status",
          "version",
          "commit",
          "metadataVersion",
          "metadataCommit",
        ].includes(key),
      ),
    );
    assert.equal(record.version, expectedVersion);
    assert.equal(record.commit, expectedCommit);
  }
  const malformed = release({
    patch: () => ({
      headers: {
        "X-Workbench-Version": privateMarker,
        "X-Workbench-Commit": privateMarker,
      },
    }),
  });
  await assert.rejects(malformed.verify(), /完整提交SHA/);
  assert.ok(!malformed.logs.join("\n").includes(privateMarker));
});

test("invalid domain, expected build and retry budgets stop before any requests", async () => {
  for (const config of [
    { domain: "user:private@release-synthetic.invalid" },
    { domain: "release-synthetic.invalid/path" },
    { domain: "release-synthetic.invalid?private=query" },
    { domain: "release-synthetic.invalid#private-fragment" },
    { expectedVersion: "" },
    { expectedCommit: expectedCommit.slice(0, 7) },
    { timeoutMs: Infinity },
    { retryIntervalMs: 0 },
    { requestTimeoutMs: -1 },
  ]) {
    const result = release({ config });
    await assert.rejects(result.verify(), /停止/);
    assert.deepEqual(result.calls, []);
  }
});
