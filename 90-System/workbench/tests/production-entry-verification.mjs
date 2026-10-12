import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readProductionAssetUrls,
  verifyProductionEntrypoints,
} from "../scripts/production-entry-verification.mjs";

const expectedVersion = "v0.5.13",
  expectedCommit = "ab".repeat(20);
const headers = {
  "X-Workbench-Version": expectedVersion,
  "X-Workbench-Commit": expectedCommit,
};
const oldHeaders = {
  "X-Workbench-Version": "v0.5.12",
  "X-Workbench-Commit": "cd".repeat(20),
};
const pages = ["/today", "/tasks", "/courses", "/materials"];
const apis = [
  "/api/local/tasks/data",
  "/api/local/tasks/status",
  "/api/local/tasks/detail?id=synthetic-readonly",
  "/api/local/tasks/save",
];
const assets = [
  "/__private/files/synthetic-private-study.pdf",
  "/__private/preview/synthetic-private-summary.md",
];
const routes = [...pages, ...apis, ...assets];
const fixedQueryUrl =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";

function entry({
  patch = () => ({}),
  privateAssetUrls = assets,
  config = {},
  frozenClock = false,
} = {}) {
  let elapsed = 0;
  const calls = [],
    waits = [],
    logs = [],
    counts = new Map();
  const options = {
    domain: "entry-synthetic.invalid",
    expectedVersion,
    expectedCommit,
    privateAssetUrls,
    now: () => (frozenClock ? 0 : elapsed),
    sleep: async (ms) => {
      waits.push(ms);
      elapsed += ms;
    },
    log: (message) => logs.push(message),
    fetchImpl: async (url, init) => {
      assert.equal(url.origin, "https://entry-synthetic.invalid");
      assert.equal(url.username, "");
      assert.equal(url.password, "");
      assert.equal(
        init.method,
        url.pathname.startsWith("/__private/") ? "HEAD" : "GET",
      );
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "manual");
      assert.equal(init.cache, "no-store");
      assert.equal(init.body, undefined);
      assert.equal(new Headers(init.headers).get("Cookie"), null);
      assert.equal(new Headers(init.headers).get("Authorization"), null);
      assert.ok(init.signal instanceof AbortSignal);
      const route = url.pathname + url.search,
        count = (counts.get(route) || 0) + 1;
      counts.set(route, count);
      calls.push({ route, method: init.method });
      const change = (await patch(route, count, init, options)) || {};
      elapsed += change.elapsedMs || 0;
      if (change.error) throw change.error;
      let status = 401,
        body = JSON.stringify({ error: "请先登录工作台" });
      const responseHeaders = new Headers(headers);
      if (pages.includes(route)) {
        status = 303;
        body = "";
        responseHeaders.set(
          "Location",
          "/auth/login?returnTo=" + encodeURIComponent(route),
        );
      }
      if (init.method === "HEAD") {
        status = 404;
        body = "";
      }
      for (const [name, value] of Object.entries(change.headers || {})) {
        if (value === null) responseHeaders.delete(name);
        else responseHeaders.set(name, value);
      }
      const response = new Response(change.body ?? body, {
        status: change.status ?? status,
        headers: responseHeaders,
      });
      if (init.method === "HEAD")
        response.text = response.json = async () =>
          assert.fail("private bytes were read");
      if (change.bodyError)
        response.json = async () => {
          throw change.bodyError;
        };
      if (change.bodyDelayMs) {
        const read = response.json.bind(response);
        response.json = async () => {
          await new Promise((resolve) =>
            setTimeout(resolve, change.bodyDelayMs),
          );
          return read();
        };
      }
      if (change.hangBody) response.json = () => new Promise(() => {});
      return response;
    },
    ...config,
  };
  return {
    verify: () => verifyProductionEntrypoints(options),
    calls,
    counts,
    waits,
    logs,
    elapsed: () => elapsed,
  };
}

test("all production entries use GET and private assets use HEAD with no credentials or bytes", async () => {
  const result = entry();
  assert.deepEqual(await result.verify(), {
    publicEntryChecks: 8,
    privateAssetHeadChecks: 2,
  });
  assert.deepEqual(
    result.calls.map(({ route }) => route),
    routes,
  );
  assert.deepEqual(result.waits, []);
});

test("empty and duplicate asset lists return unique HEAD proof counts", async () => {
  const empty = entry({ privateAssetUrls: [] });
  assert.deepEqual(await empty.verify(), {
    publicEntryChecks: 8,
    privateAssetHeadChecks: 0,
  });
  const shared = entry({ privateAssetUrls: [...assets, assets[0]] });
  assert.deepEqual(await shared.verify(), {
    publicEntryChecks: 8,
    privateAssetHeadChecks: 2,
  });
  assert.equal(shared.counts.get(assets[0]), 1);
});

for (const endpoint of routes) {
  test(`valid mixed headers converge at ${endpoint.startsWith("/__private/") ? "/__private/[redacted]" : endpoint.split("?")[0]}`, async () => {
    const result = entry({
      patch: (route, count) =>
        route === endpoint && count === 1 ? { headers: oldHeaders } : {},
    });
    await result.verify();
    assert.deepEqual(result.waits, [5000]);
    assert.equal(result.counts.get(endpoint), 2);
  });
}

test("persistently old or mixed versions exhaust one overall deadline", async () => {
  for (const patch of [
    () => ({ headers: oldHeaders }),
    (route, count) =>
      (count % 2 ? route === "/tasks" : route === assets[0])
        ? { headers: oldHeaders }
        : {},
  ]) {
    const result = entry({ patch });
    await assert.rejects(result.verify(), /完整提交SHA.*时限/);
    assert.equal(result.elapsed(), 30000);
    assert.equal(result.calls.length, 6 * routes.length);
    assert.deepEqual(result.waits, Array(6).fill(5000));
  }
});

test("nonadvancing clocks and partial waits remain bounded", async () => {
  const frozen = entry({
    frozenClock: true,
    patch: () => ({ headers: oldHeaders }),
  });
  await assert.rejects(frozen.verify(), /完整提交SHA/);
  assert.equal(frozen.calls.length, 7 * routes.length);
  const partial = entry({
    config: { timeoutMs: 12000 },
    patch: () => ({ headers: oldHeaders }),
  });
  await assert.rejects(partial.verify(), /完整提交SHA/);
  assert.deepEqual(partial.waits, [5000, 5000, 2000]);
});

test("the expected SHA is captured before awaiting and never replaced by observed versions", async () => {
  const result = entry({
    patch: (route, count, init, options) => {
      options.expectedVersion = "v0.5.12";
      options.expectedCommit = oldHeaders["X-Workbench-Commit"];
      return count === 1 ? { headers: oldHeaders } : {};
    },
  });
  await result.verify();
  assert.deepEqual(result.waits, [5000]);
  assert.ok(result.logs.at(-1).includes(expectedCommit));
});

test("invalid status, response Cookie and task body failures stop without retry even when headers are old", async () => {
  const cases = [
    ["/tasks", { status: 200 }],
    ["/today", { status: 302 }],
    ["/courses", { headers: { "Set-Cookie": "synthetic-private-cookie" } }],
    ["/api/local/tasks/data", { status: 200 }],
    ["/api/local/tasks/status", { status: 403 }],
    [
      "/api/local/tasks/save",
      {
        body: JSON.stringify({
          error: "请先登录工作台",
          tasks: ["synthetic-private"],
        }),
      },
    ],
    [
      "/api/local/tasks/detail?id=synthetic-readonly",
      { body: JSON.stringify({ error: "synthetic-private-account" }) },
    ],
    ["/api/local/tasks/status", { body: "not-json" }],
    [
      "/api/local/tasks/data",
      { headers: { "Set-Cookie": "synthetic-private-cookie" } },
    ],
    [assets[0], { status: 200 }],
    [assets[0], { status: 500 }],
    [assets[0], { status: 302 }],
    [assets[0], { headers: { "Set-Cookie": "synthetic-private-cookie" } }],
  ];
  for (const [endpoint, change] of cases) {
    const result = entry({
      patch: (route) => ({
        headers: oldHeaders,
        ...(route === endpoint ? change : {}),
        ...(route === endpoint
          ? { headers: { ...oldHeaders, ...change.headers } }
          : {}),
      }),
    });
    await assert.rejects(result.verify(), /只读入口验收失败/);
    assert.deepEqual(result.waits, []);
    assert.equal(result.elapsed(), 0);
    assert.ok(!result.logs.join("\n").includes("synthetic-private"));
  }
});

test("redirects must stay on the same HTTPS origin and exact login path", async () => {
  for (const location of [
    "https://outside.invalid/auth/login",
    "//outside.invalid/auth/login",
    "http://entry-synthetic.invalid/auth/login",
    "/auth/register",
    "https://user:private@entry-synthetic.invalid/auth/login",
    "/auth/login#private",
    "/auth/login?returnTo=https%3A%2F%2Foutside.invalid",
    "/auth/login?returnTo=%2F%2Foutside.invalid",
    "/auth/login?returnTo=%2F%5Coutside.invalid",
    "/auth/login?secret=synthetic-private",
    null,
  ]) {
    for (const endpoint of ["/tasks", assets[0]]) {
      const result = entry({
        patch: (route) =>
          route === endpoint
            ? { status: 303, headers: { ...oldHeaders, Location: location } }
            : {},
      });
      await assert.rejects(result.verify(), /重定向/);
      assert.deepEqual(result.waits, []);
      assert.ok(!result.logs.join("\n").includes("outside.invalid"));
    }
  }
  const safe = entry({
    patch: (route) =>
      route === assets[0]
        ? {
            status: 303,
            headers: {
              Location: "/auth/login?returnTo=" + encodeURIComponent(route),
            },
          }
        : {},
  });
  await safe.verify();
});

test("HEAD permits only explicitly denied statuses and never reads a body", async () => {
  for (const status of [303, 401, 403, 404, 405]) {
    const result = entry({
      patch: (route) =>
        route.startsWith("/__private/")
          ? {
              status,
              ...(status === 303
                ? { headers: { Location: "/auth/login" } }
                : {}),
            }
          : {},
    });
    await result.verify();
  }
});

test("missing and malformed build headers are fatal rather than stale versions", async () => {
  for (const change of [
    { "X-Workbench-Version": null },
    { "X-Workbench-Version": "synthetic-private-version" },
    { "X-Workbench-Commit": expectedCommit.slice(0, 7) },
    { "X-Workbench-Commit": null },
  ]) {
    const result = entry({
      patch: (route) => (route === "/tasks" ? { headers: change } : {}),
    });
    await assert.rejects(result.verify(), /完整提交SHA/);
    assert.deepEqual(result.waits, []);
    assert.ok(!result.logs.join("\n").includes("synthetic-private-version"));
  }
});

test("allowlisted fetch and body network errors retry; TLS and unknown errors stop with redacted messages", async () => {
  const transient = new TypeError("synthetic-private-error", {
    cause: Object.assign(new Error("synthetic-private-cause"), {
      code: "ECONNRESET",
    }),
  });
  for (const change of [
    { error: transient },
    { bodyError: transient },
    { error: new DOMException("synthetic-private-timeout", "TimeoutError") },
  ]) {
    const result = entry({
      patch: (route, count) =>
        route === "/api/local/tasks/data" && count === 1 ? change : {},
    });
    await result.verify();
    assert.deepEqual(result.waits, [5000]);
    assert.ok(!result.logs.join("\n").includes("synthetic-private"));
  }
  for (const change of [
    { error: new Error("synthetic-private-unknown") },
    { bodyError: new Error("synthetic-private-body") },
    {
      error: new TypeError("fetch failed", {
        cause: Object.assign(new Error("synthetic-private-certificate"), {
          code: "ERR_TLS_CERT_ALTNAME_INVALID",
        }),
      }),
    },
  ]) {
    const result = entry({
      patch: (route) => (route === "/api/local/tasks/data" ? change : {}),
    });
    await assert.rejects(
      result.verify(),
      (error) =>
        /只读入口验收失败/.test(error.message) &&
        !error.message.includes("synthetic-private"),
    );
    assert.deepEqual(result.waits, []);
    assert.ok(!result.logs.join("\n").includes("synthetic-private"));
  }
});

test("temporary network failure cannot postpone another endpoint security failure", async () => {
  const result = entry({
    patch: (route) =>
      route === "/today"
        ? { error: new DOMException("timeout", "TimeoutError") }
        : route === "/tasks"
          ? { headers: { ...oldHeaders, "Set-Cookie": "private" } }
          : {},
  });
  await assert.rejects(result.verify(), /Cookie/);
  assert.deepEqual(result.waits, []);
  assert.deepEqual(
    result.calls.map(({ route }) => route),
    ["/today", "/tasks"],
  );
});

test("shared deadline bounds fetch and body transports that ignore AbortSignal", async () => {
  for (const hangFetch of [true, false]) {
    const keepAlive = setTimeout(() => {}, 2000);
    try {
      const result = entry({
        config: {
          timeoutMs: 20,
          requestTimeoutMs: 3,
          retryIntervalMs: 2,
          now: () => performance.now(),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          ...(hangFetch ? { fetchImpl: () => new Promise(() => {}) } : {}),
        },
        patch: (route) =>
          route === "/api/local/tasks/data" ? { hangBody: true } : {},
      });
      await assert.rejects(result.verify(), /完整提交SHA.*时限/);
      assert.ok(!result.logs.join("\n").includes("synthetic-private"));
    } finally {
      clearTimeout(keepAlive);
    }
  }
});

test("HEAD concurrency stays at four and a fatal response prevents further queueing", async () => {
  const many = Array.from(
    { length: 67 },
    (_, index) => "/__private/files/synthetic-" + index + ".pdf",
  );
  let active = 0,
    maxActive = 0;
  const result = entry({
    privateAssetUrls: many,
    patch: async (route) => {
      if (!route.startsWith("/__private/")) return {};
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return {};
    },
  });
  assert.deepEqual(await result.verify(), {
    publicEntryChecks: 8,
    privateAssetHeadChecks: 67,
  });
  assert.equal(maxActive, 4);
  const fatal = entry({
    privateAssetUrls: many,
    patch: async (route) => {
      if (!route.startsWith("/__private/")) return {};
      if (route === many[0]) return { status: 200 };
      return new Promise(() => {});
    },
  });
  await assert.rejects(fatal.verify(), /私有资料HEAD/);
  assert.ok(fatal.calls.filter(({ method }) => method === "HEAD").length <= 4);
  assert.deepEqual(fatal.waits, []);
});

test("diagnostics redact all private asset paths, query strings, bodies and Cookies", async () => {
  const result = entry();
  await result.verify();
  for (const message of result.logs) {
    const item = JSON.parse(message.slice("线上入口只读回读：".length));
    assert.deepEqual(Object.keys(item), [
      "endpoint",
      "status",
      "version",
      "commit",
    ]);
    assert.ok(!item.endpoint.includes("?"));
    assert.equal(item.version, expectedVersion);
    assert.equal(item.commit, expectedCommit);
  }
  assert.equal(
    result.logs.filter((message) => message.includes("/__private/[redacted]"))
      .length,
    2,
  );
  assert.ok(!result.logs.join("\n").includes("synthetic-private"));
  assert.ok(!result.logs.join("\n").includes("synthetic-readonly"));
});

test("invalid private paths, domain, build or budget stop before any network", async () => {
  for (const value of [
    "/public.pdf",
    "//outside.invalid/__private/file.pdf",
    "/__private/",
    "/__private/file.pdf?secret=private",
    "/__private/file.pdf#secret",
    "/__private/../file.pdf",
    "/__private/%2e%2e/file.pdf",
    "/__private/%252e%252e/file.pdf",
    "/__private/%2Foutside.pdf",
    "/__private/%5cfile.pdf",
    "/__private/space file.pdf",
    "https://entry-synthetic.invalid/__private/file.pdf",
    "/__private//file.pdf",
    "/__private/%ZZ.pdf",
  ]) {
    const result = entry({ privateAssetUrls: [value] });
    await assert.rejects(result.verify(), /私有资料URL/);
    assert.deepEqual(result.calls, []);
    assert.deepEqual(result.logs, []);
  }
  for (const config of [
    { domain: "user:private@entry-synthetic.invalid" },
    { domain: "entry-synthetic.invalid/path" },
    { expectedCommit: expectedCommit.slice(0, 7) },
    { expectedVersion: "" },
    { timeoutMs: Infinity },
    { retryIntervalMs: 0 },
    { requestTimeoutMs: -1 },
  ]) {
    const result = entry({ config });
    await assert.rejects(result.verify(), /验收失败/);
    assert.deepEqual(result.calls, []);
  }
});

function assetResponse(
  row = {
    fileAssets: JSON.stringify({
      "synthetic-private-file-key": { url: assets[0], type: "private-type" },
    }),
    previewAssets: JSON.stringify({
      "synthetic-private-preview-key": { url: assets[1] },
      shared: { url: assets[0] },
    }),
  },
) {
  return { success: true, result: [{ success: true, results: [row] }] };
}

test("asset manifest lookup uses existing token at one fixed D1 SELECT endpoint and returns only unique URL values", async () => {
  const token = "synthetic-existing-private-token";
  const calls = [];
  const result = await readProductionAssetUrls({
    env: {
      CLOUDFLARE_API_TOKEN: token,
      CLOUDFLARE_ACCOUNT_ID: "ignored-private-account",
      DATABASE_ID: "ignored-private-db",
    },
    fetchImpl: async (url, init) => {
      calls.push(url);
      assert.equal(url, fixedQueryUrl);
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.Authorization, "Bearer " + token);
      assert.equal(new Headers(init.headers).get("Cookie"), null);
      const query = JSON.parse(init.body);
      assert.deepEqual(query.params, []);
      assert.equal(
        query.sql,
        "SELECT json_extract(payload,'$.fileAssets') AS fileAssets, json_extract(payload,'$.previewAssets') AS previewAssets FROM workbench_snapshot WHERE id='personal'",
      );
      assert.ok(!/INSERT|UPDATE|DELETE|DROP|CREATE|ALTER/i.test(query.sql));
      return Response.json(assetResponse());
    },
  });
  assert.deepEqual(result, assets);
  assert.equal(calls.length, 1);
  assert.ok(!JSON.stringify(result).includes("file-key"));
  assert.ok(!JSON.stringify(result).includes(token));
});

test("missing token and malformed/error D1 results fail with fixed messages that contain no credentials or response data", async () => {
  await assert.rejects(
    readProductionAssetUrls({
      env: {},
      fetchImpl: () => assert.fail("no token requested network"),
    }),
    /既有Cloudflare凭据不可用/,
  );
  for (const fetchImpl of [
    async () => {
      throw new Error("synthetic-private-token");
    },
    async () => new Response("synthetic-private-token", { status: 403 }),
    async () => new Response("synthetic-private-token", { status: 200 }),
    async () =>
      Response.json({
        success: false,
        errors: [{ message: "synthetic-private-token" }],
      }),
    async () => Response.json(assetResponse(null)),
    async () => Response.json({ success: true, result: [] }),
    async () =>
      Response.json({
        success: true,
        result: [{ success: true, results: [] }],
      }),
    async () =>
      Response.json(assetResponse({ fileAssets: "{}", previewAssets: "[]" })),
    async () =>
      Response.json(
        assetResponse({ fileAssets: "{}", previewAssets: "not-json" }),
      ),
    async () =>
      Response.json(
        assetResponse({
          fileAssets: JSON.stringify({
            private: { url: "https://outside.invalid/private" },
          }),
          previewAssets: "{}",
        }),
      ),
    async () =>
      Response.json(
        assetResponse({
          fileAssets: JSON.stringify({ private: "synthetic-private-token" }),
          previewAssets: "{}",
        }),
      ),
  ]) {
    await assert.rejects(
      readProductionAssetUrls({
        env: { CLOUDFLARE_API_TOKEN: "synthetic-private-token" },
        fetchImpl,
      }),
      (error) =>
        /验收失败/.test(error.message) &&
        !error.message.includes("synthetic-private-token"),
    );
  }
});
