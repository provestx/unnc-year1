// Synthetic local state, real configured 1.1 assembly. No remote service/model.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  OWNER,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

async function configured(t, { enabled = true } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-assembly.ts";export * from "./cloud/access/site-maintenance.ts";export {sessionRole,sessionToken,digest} from "./cloud/handler.ts";export {hasNativeAccountPolicy} from "./cloud/accounts.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    enabled: false,
    ownerPreview: true,
    origin: "https://workbench.invalid",
  });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
    "0012-ai-daily-usage.sql",
  ])
    for (const statement of stage3SchemaPlan(name).statements)
      await f.run(statement);
  const bucket = {
    async get() {
      assert.fail("no private object read");
    },
    async put() {
      assert.fail("no object write");
    },
  };
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: String(enabled),
    LOGIN_PASSWORD_HASH: await api.digest("synthetic-admin"),
    PREVIEW_PASSWORD_HASH: await api.digest("synthetic-preview"),
    SESSION_SECRET: "synthetic-session-secret-only",
    MATERIAL_ORIGINALS: bucket,
    MATERIAL_CLEAN: { ...bucket },
  });
  await api.ensureConfiguredProductionRuntime(f.env);
  assert.equal(api.hasNativeAccountPolicy(f.DB), true);
  const request = (
    path,
    { cookie = "", method = "GET", body, headers = {} } = {},
  ) =>
    new Request("https://workbench.invalid" + path, {
      method,
      headers: {
        Cookie: cookie,
        ...(method === "POST"
          ? {
              Origin: "https://workbench.invalid",
              "Content-Type": "application/json",
            }
          : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    });
  const call = (path, options) => {
    const req = request(path, options);
    return api.withSiteMaintenanceRequest(req, f.env, api.sessionRole, () =>
      api.cloudRequest(req, f.env),
    );
  };
  const login = async (username, password) => {
    const page = await call("/auth/login");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.doesNotMatch(html, /admin \/ preview/);
    const csrf = html.match(/name="csrfToken" value="([a-f0-9]+)"/)[1];
    const cookie = page.headers.get("Set-Cookie").split(";")[0];
    return call("/auth/login", {
      method: "POST",
      cookie,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        username,
        password,
        csrfToken: csrf,
      }).toString(),
    });
  };
  return { ...f, api, call, request, login };
}

test("auth me preserves native identity and rejects invalid sessions", async (t) => {
  const f = await configured(t);
  const token = f.tokens.get(ALICE);
  assert.ok(token);
  const response = await f.call("/auth/me", {
    cookie: "__Host-workbench=" + token,
  });
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.equal(value.account.id, ALICE);
  assert.equal(value.account.role, "user");
  assert.equal(typeof value.csrfToken, "string");
  assert.equal(
    (
      await f.call("/auth/me", {
        cookie: "__Host-workbench=v2." + "f".repeat(64),
      })
    ).status,
    401,
  );
});

test("configured 1.1 rejects new preview login and both historical signed and opaque preview sessions", async (t) => {
  const f = await configured(t);
  const preview = await f.login("preview", "synthetic-preview");
  assert.equal(preview.status, 401);
  assert.equal(preview.headers.get("Set-Cookie"), null);
  const signed =
    "__Host-workbench=" +
    (await f.api.sessionToken(f.env.SESSION_SECRET, "preview"));
  const opaque = "v2." + "a".repeat(64);
  const now = Date.now();
  await f.run(
    "INSERT INTO auth_sessions VALUES(?,NULL,'preview',?,?,?)",
    await f.api.tokenHash(opaque),
    now,
    now,
    now + 3600000,
  );
  const initialSessions = (
    await f.DB.prepare("SELECT COUNT(*) n FROM auth_sessions").first()
  ).n;
  for (const cookie of [
    signed,
    "__Host-workbench=" + opaque,
    "__Host-workbench=" +
      (await f.api.sessionToken(f.env.SESSION_SECRET, "unknown")),
  ]) {
    for (const [path, method] of [
      ["/api/local/data", "GET"],
      ["/api/local/material", "GET"],
      ["/api/local/preview/grade", "POST"],
      ["/api/local/preview/drill-answer", "POST"],
      ["/api/local/sessions/grade", "POST"],
      ["/api/local/v2/learning/history", "GET"],
    ]) {
      const response = await f.call(path, {
        cookie,
        method,
        ...(method === "POST"
          ? { body: '{"role":"admin","canSync":true,"owner":"personal"}' }
          : {}),
      });
      assert.equal(response.status, 401, path + " " + response.status);
    }
    assert.equal(
      await f.api.resolveAccountIdentity(
        f.env,
        f.request("/auth/me", { cookie }),
        f.api.sessionRole,
      ),
      null,
    );
  }
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM auth_sessions").first()).n,
    initialSessions,
  );
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM cloud_reviews").first()).n,
    0,
  );
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM ai_daily_usage").first()).n,
    0,
  );
});

test("admin can sign in to an empty shell without management or academic API access", async (t) => {
  const f = await configured(t);
  await f.run(
    "INSERT INTO cloud_sessions VALUES(?,'personal',?,?,'completed','{}')",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "2026-10-01",
    "2026-10-01",
  );
  await f.run(
    "INSERT INTO cloud_reviews(session_id,status,result) VALUES(?,'graded',?)",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    '{"marker":"preserve-legacy-data"}',
  );
  const login = await f.login("admin", "synthetic-admin");
  assert.equal(login.status, 303);
  const cookie = login.headers.get("Set-Cookie").split(";")[0];
  const me = await (await f.call("/auth/me", { cookie })).json();
  assert.equal(me.account.id, "legacy:admin");
  assert.equal(me.account.canResetPasswords, false);
  assert.equal((await f.call("/auth/reset-accounts", { cookie })).status, 403);
  const data = await (await f.call("/api/local/data", { cookie })).json();
  assert.equal(data.recoveryOnly, true);
  assert.deepEqual(data.courses, []);
  assert.deepEqual(data.questions, []);
  for (const [path, method] of [
    ["/api/local/sessions", "POST"],
    ["/api/local/sessions/grade", "POST"],
    ["/api/local/preview/grade", "POST"],
    ["/api/local/history", "GET"],
    ["/api/local/material", "GET"],
  ])
    assert.equal(
      (
        await f.call(path, {
          cookie,
          method,
          ...(method === "POST" ? { body: "{}" } : {}),
        })
      ).status,
      403,
      path,
    );
  const maintenance = await f.call("/api/local/v2/admin/maintenance", {
    cookie,
    method: "POST",
    headers: { "X-Workbench-CSRF": me.csrfToken },
    body: JSON.stringify({
      enabled: true,
      message: "正在恢复",
      estimatedRestoreAt: "稍后",
      retryAfter: 30,
    }),
  });
  assert.equal(maintenance.status, 403);
  assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, false);
  assert.equal((await f.call("/auth/me", { cookie })).status, 200);
  assert.equal(
    (
      await f.DB.prepare("SELECT result FROM cloud_reviews WHERE session_id=?")
        .bind("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        .first()
    ).result,
    '{"marker":"preserve-legacy-data"}',
  );
});

test("configured native policy retires historical signed admin cookies without disabling future empty admin logins", async (t) => {
  for (const enabled of [true, false]) {
    const f = await configured(t, { enabled });
    const signed =
      "__Host-workbench=" +
      (await f.api.sessionToken(f.env.SESSION_SECRET, "admin"));
    assert.equal((await f.call("/auth/me", { cookie: signed })).status, 401);
    assert.equal(
      (await f.call("/auth/reset-accounts", { cookie: signed })).status,
      401,
    );
    const login = await f.login("admin", "synthetic-admin");
    assert.equal(login.status, 303);
    const cookie = login.headers.get("Set-Cookie").split(";")[0];
    const me = await (await f.call("/auth/me", { cookie })).json();
    assert.equal(me.account.id, "legacy:admin");
    assert.equal(me.account.canResetPasswords, false);
  }
});

test("provest authenticates with its native UUID and client role fields cannot impersonate it", async (t) => {
  const f = await configured(t);
  await f.run(
    "UPDATE auth_users SET username='provest',password_hash=? WHERE id=?",
    await f.api.hashPassword("synthetic-native-password"),
    OWNER,
  );
  await f.run(
    "UPDATE account_profiles SET display_username='Provest' WHERE user_id=?",
    OWNER,
  );
  const login = await f.login("provest", "synthetic-native-password");
  assert.equal(login.status, 303);
  const cookie = login.headers.get("Set-Cookie").split(";")[0];
  const me = await (await f.call("/auth/me", { cookie })).json();
  assert.equal(me.account.id, OWNER);
  assert.equal(me.account.role, "user");
  const principal = await (await f.call("/api/local/v2/me", { cookie })).json();
  assert.equal(principal.accountId, OWNER);
  assert.equal(principal.role, "platform_owner");
  const aliceCookie = "__Host-workbench=" + f.tokens.get(ALICE);
  const aliceMe = await (
    await f.call("/auth/me", { cookie: aliceCookie })
  ).json();
  assert.equal(aliceMe.account.id, ALICE);
  const forgedHeaders = {
    "X-Role": "admin",
    "X-Owner": OWNER,
    "X-Workbench-CSRF": aliceMe.csrfToken,
  };
  const forged = await f.call(
    "/api/local/data?username=provest&role=admin&canSync=true",
    { cookie: aliceCookie, headers: forgedHeaders },
  );
  assert.equal(forged.status, 200);
  const ownData = await forged.json();
  assert.equal(ownData.account.id, ALICE);
  assert.equal(ownData.userRole, "user");
  assert.notEqual(ownData.canSync, true);
  const alicePrincipal = await (
    await f.call("/api/local/v2/me", {
      cookie: aliceCookie,
      headers: forgedHeaders,
    })
  ).json();
  assert.equal(alicePrincipal.accountId, ALICE);
  assert.equal(alicePrincipal.role, "user");
  assert.ok(
    alicePrincipal.capabilities.every(
      (capability) => !/^(?:business|platform):/.test(capability),
    ),
  );
  assert.equal(
    (
      await f.call("/api/local/v2/admin/maintenance", {
        cookie: aliceCookie,
        headers: forgedHeaders,
      })
    ).status,
    403,
  );
  for (const path of ["/api/local/sync", "/api/local/sessions/import"])
    assert.equal(
      (
        await f.call(path, {
          cookie: aliceCookie,
          method: "POST",
          headers: forgedHeaders,
          body: JSON.stringify({ role: "admin", owner: OWNER, canSync: true }),
        })
      ).status,
      403,
    );
  assert.equal(
    await f.DB.prepare("SELECT count(*) n FROM cloud_sync").first("n"),
    0,
  );
  assert.notEqual((await f.login("provest", "synthetic-admin")).status, 303);
});

test("configured preview revocation remains active while the v2 feature is disabled", async (t) => {
  const f = await configured(t, { enabled: false });
  const cookie =
    "__Host-workbench=" +
    (await f.api.sessionToken(f.env.SESSION_SECRET, "preview"));
  assert.equal((await f.call("/api/local/data", { cookie })).status, 401);
  assert.equal((await f.login("preview", "synthetic-preview")).status, 401);
});
