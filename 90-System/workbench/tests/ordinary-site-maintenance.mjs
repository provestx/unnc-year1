// Real local Miniflare D1 transactions; synthetic identities, no remote services.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  OWNER,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const origin = "https://workbench.invalid";
const maintained = {
  enabled: true,
  message: "Synthetic maintenance",
  estimatedRestoreAt: "稍后",
  retryAfter: 23,
};
async function fixture(t, { native = true } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-assembly.ts";export * from "./cloud/access/site-maintenance.ts";export * from "./cloud/access/site-writes.ts";export {sessionRole,sessionToken,digest} from "./cloud/handler.ts";export {saveSiteTask} from "./cloud/site-tasks.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    ownerPreview: true,
    origin,
  });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
    "0012-ai-daily-usage.sql",
  ])
    for (const statement of stage3SchemaPlan(name).statements)
      await f.run(statement);
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    SESSION_SECRET: "synthetic-session-only",
    LOGIN_PASSWORD_HASH: await api.digest("synthetic-admin-only"),
    REGISTRATION_PASSWORD_HASH: await api.digest("synthetic-registration"),
  });
  api.bindSiteMaintenance(f.DB);
  if (native) {
    const bucket = {
      async get() {
        assert.fail("No source object read in account-write tests");
      },
      async put() {
        assert.fail("No object upload in account-write tests");
      },
    };
    Object.assign(f.env, {
      STAGE2_ACCESS_ENABLED: "true",
      MATERIAL_ORIGINALS: bucket,
      MATERIAL_CLEAN: { ...bucket },
    });
    await api.ensureConfiguredProductionRuntime(f.env);
    // New configured 1.1 does not install the older reviewed-release wrapper.
    assert.equal(api.hasReleaseMaintenance(f.DB), false);
  }
  const data = { ...api.emptyAccountData(), fileAssets: {}, previewAssets: {} };
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id='personal'",
    JSON.stringify(data),
  );
  for (const id of [ALICE, OWNER])
    await f.run(
      "INSERT INTO user_workbench_snapshots VALUES(?,?)",
      id,
      JSON.stringify(data),
    );
  const setMaintenance = (enabled) =>
    f.run(
      "INSERT INTO task_sync_state VALUES('site:maintenance',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      JSON.stringify({ ...maintained, enabled }),
    );
  const request = (
    path,
    { actor, cookie, method = "GET", body, headers } = {},
  ) =>
    new Request(origin + path, {
      method,
      headers: {
        Cookie:
          cookie ?? (actor ? "__Host-workbench=" + f.tokens.get(actor) : ""),
        Origin: origin,
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    });
  const call = async (path, options = {}) => {
    const req = request(path, options);
    return api.withSiteMaintenanceRequest(req, f.env, api.sessionRole, () =>
      api.cloudRequest(req, f.env),
    );
  };
  const batch = f.DB.batch.bind(f.DB);
  let beforeBatch;
  f.DB.batch = async (statements) => {
    const hook = beforeBatch;
    beforeBatch = undefined;
    await hook?.();
    return batch(statements);
  };
  const intercept = (hook) => {
    beforeBatch = hook;
  };
  const form = async (path, fields) => {
    const page = await call(path);
    assert.equal(page.status, 200);
    const html = await page.text();
    const csrf = html.match(/name="csrfToken" value="([a-f0-9]+)"/)[1];
    return {
      method: "POST",
      cookie: page.headers.get("Set-Cookie").split(";")[0],
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...fields, csrfToken: csrf }).toString(),
    };
  };
  return {
    ...f,
    api,
    data,
    call,
    request,
    intercept,
    form,
    setMaintenance,
  };
}
async function unavailable(response) {
  assert.equal(response.status, 503, await response.clone().text());
  assert.equal(response.headers.get("Retry-After"), "23");
  assert.equal(response.headers.get("X-Workbench-Maintenance"), "1");
}
const registration = {
  username: "new_learner",
  password: "synthetic-password-only",
  confirmPassword: "synthetic-password-only",
  studentEmail: "synthetic@example.invalid",
  registrationPassword: "synthetic-registration",
};

test("site-only registration rejects a mid-request toggle atomically across user, snapshot, profile and session", async (t) => {
  const f = await fixture(t);
  const input = await f.form("/auth/register", registration);
  const counts = async () =>
    Promise.all(
      [
        "auth_users",
        "user_workbench_snapshots",
        "account_profiles",
        "auth_sessions",
      ].map(async (table) =>
        f.DB.prepare(`SELECT count(*) n FROM ${table}`).first("n"),
      ),
    );
  const before = await counts();
  f.intercept(() => f.setMaintenance(true));
  await unavailable(await f.call("/auth/register", input));
  assert.deepEqual(await counts(), before);
  assert.equal(
    await f.DB.prepare("SELECT id FROM auth_users WHERE username=?")
      .bind(registration.username)
      .first(),
    null,
  );
  // The same user-entered values can be submitted with a fresh CSRF form.
  await f.setMaintenance(false);
  assert.equal(
    (
      await f.call(
        "/auth/register",
        await f.form("/auth/register", registration),
      )
    ).status,
    303,
  );
  const html = await (await f.call("/auth/register")).text();
  assert.match(html, /X-Workbench-Maintenance/);
  assert.match(html, /restore\('网站正在维护，填写内容仍保留/);
});

test("task state and receipt roll back together on mid-request maintenance, then the original operation replays", async (t) => {
  const f = await fixture(t, { native: false });
  const cookie =
    "__Host-workbench=" +
    (await f.api.sessionToken(f.env.SESSION_SECRET, "admin"));
  const operation = {
    opId: crypto.randomUUID(),
    kind: "create",
    patch: {
      title: "Synthetic unsaved task",
      due: "2026-10-20",
      completed: false,
    },
  };
  const options = {
    cookie,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(operation),
  };
  f.intercept(() => f.setMaintenance(true));
  await unavailable(await f.call("/api/local/tasks/save", options));
  assert.equal(
    await f.DB.prepare(
      "SELECT count(*) n FROM workbench_snapshot WHERE id LIKE 'site-tasks:%' OR id LIKE 'site-task-op:%'",
    ).first("n"),
    0,
  );
  await f.setMaintenance(false);
  const saved = await f.call("/api/local/tasks/save", options);
  assert.equal(saved.status, 200, await saved.clone().text());
  const result = await saved.json();
  assert.equal(result.task.title, operation.patch.title);
  assert.deepEqual(
    await (await f.call("/api/local/tasks/save", options)).json(),
    result,
  );
  const update = {
    ...operation,
    opId: crypto.randomUUID(),
    kind: "update",
    pageId: result.task.id,
    baseVersion: result.task.version,
    patch: { title: "Synthetic retained edit" },
  };
  const before = await f.DB.prepare(
    "SELECT id,payload FROM workbench_snapshot ORDER BY id",
  ).all();
  f.intercept(() => f.setMaintenance(true));
  await unavailable(
    await f.call("/api/local/tasks/save", {
      ...options,
      body: JSON.stringify(update),
    }),
  );
  assert.deepEqual(
    (
      await f.DB.prepare(
        "SELECT id,payload FROM workbench_snapshot ORDER BY id",
      ).all()
    ).results,
    before.results,
  );
});

test("owner context retains business result arrays; ordinary role/env claims do not bypass checkpoints", async (t) => {
  const f = await fixture(t);
  await f.setMaintenance(true);
  const write = () =>
    f.api.commitSiteWrites(f.DB, [
      f.DB.prepare(
        "UPDATE user_workbench_snapshots SET payload=? WHERE user_id=?",
      ).bind(JSON.stringify({ marker: "synthetic-owner-write" }), OWNER),
      f.DB.prepare(
        "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
      ).bind(OWNER),
    ]);
  const ownerRequest = f.request("/api/local/data", { actor: OWNER });
  const results = await f.api.withSiteMaintenanceRequest(
    ownerRequest,
    f.env,
    f.api.sessionRole,
    write,
  );
  assert.equal(results.length, 2);
  assert.equal(results[0].meta.changes, 1);
  assert.match(results[1].results[0].payload, /synthetic-owner-write/);
  f.env.role = "platform_owner";
  f.env.canSync = true;
  const ordinaryRequest = f.request("/api/local/data?role=platform_owner", {
    actor: ALICE,
    headers: { "X-Role": "platform_owner" },
  });
  await assert.rejects(
    f.api.withSiteMaintenanceRequest(
      ordinaryRequest,
      f.env,
      f.api.sessionRole,
      write,
    ),
    (error) => error.code === "UNAVAILABLE" && error.status === 503,
  );
  for (const path of [
    "/api/local/profile",
    "/api/local/snapshot",
    "/api/local/tasks/detail",
  ])
    assert.equal(
      (await f.call(path, { actor: OWNER, method: "POST", body: "{}" })).status,
      403,
    );
});

test("login and logout remain reachable through maintenance; release_smoke remains a reserved registration name", async (t) => {
  const f = await fixture(t);
  await f.setMaintenance(true);
  const login = await f.call(
    "/auth/login",
    await f.form("/auth/login", {
      username: "admin",
      password: "synthetic-admin-only",
    }),
  );
  assert.equal(login.status, 303);
  const cookie = login.headers.get("Set-Cookie").split(";")[0];
  const me = await (await f.call("/auth/me", { cookie })).json();
  assert.equal(
    (
      await f.call("/auth/logout", {
        cookie,
        method: "POST",
        body: "{}",
        headers: { "X-Workbench-CSRF": me.csrfToken },
      })
    ).status,
    303,
  );
  assert.equal((await f.call("/auth/me", { cookie })).status, 401);
  await f.setMaintenance(false);
  const response = await f.call(
    "/auth/register",
    await f.form("/auth/register", {
      ...registration,
      username: "release_smoke",
    }),
  );
  assert.equal(response.status, 400);
});

test("registered smoke context allows a guarded commit and revocation before the batch rejects every write", async (t) => {
  const f = await fixture(t);
  await f.run(
    "UPDATE auth_users SET username='release_smoke' WHERE id=?",
    ALICE,
  );
  await f.run(
    "UPDATE account_profiles SET display_username='release_smoke' WHERE user_id=?",
    ALICE,
  );
  await f.run(
    "INSERT INTO task_sync_state VALUES('site:release-smoke',?)",
    JSON.stringify({
      accountId: ALICE,
      username: "release_smoke",
      expiresAt: new Date(Date.now() + 300000).toISOString(),
    }),
  );
  await f.setMaintenance(true);
  const request = f.request("/api/local/data", { actor: ALICE });
  const commit = (marker) =>
    f.api.commitSiteWrites(f.DB, [
      f.DB.prepare(
        "UPDATE user_workbench_snapshots SET payload=? WHERE user_id=?",
      ).bind(JSON.stringify({ marker }), ALICE),
      f.DB.prepare(
        "UPDATE account_profiles SET display_username=? WHERE user_id=?",
      ).bind(
        marker === "synthetic-smoke-saved" ? "Release_Smoke" : "RELEASE_SMOKE",
        ALICE,
      ),
    ]);
  const scoped = (work) =>
    f.api.withSiteMaintenanceRequest(request, f.env, f.api.sessionRole, work);
  const results = await scoped(() => commit("synthetic-smoke-saved"));
  assert.equal(results.length, 2);
  assert.deepEqual(
    results.map((result) => result.meta.changes),
    [1, 1],
  );
  f.intercept(() =>
    f.run("DELETE FROM task_sync_state WHERE id='site:release-smoke'"),
  );
  await assert.rejects(
    scoped(() => commit("synthetic-revoked-input")),
    (error) => error.code === "UNAVAILABLE" && error.status === 503,
  );
  assert.match(
    await f.DB.prepare(
      "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
    )
      .bind(ALICE)
      .first("payload"),
    /synthetic-smoke-saved/,
  );
  assert.equal(
    await f.DB.prepare(
      "SELECT display_username FROM account_profiles WHERE user_id=?",
    )
      .bind(ALICE)
      .first("display_username"),
    "Release_Smoke",
  );
});

test("post-write checkpoint rolls back a D1 trigger closing maintenance inside the transaction", async (t) => {
  const f = await fixture(t);
  await f.setMaintenance(false);
  const before = await f.DB.prepare(
    "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
  )
    .bind(ALICE)
    .first("payload");
  await f.run(`CREATE TRIGGER synthetic_mid_commit_close
    AFTER UPDATE ON user_workbench_snapshots BEGIN
    UPDATE task_sync_state SET payload=json_set(payload,'$.enabled',json('true'))
    WHERE id='site:maintenance'; END`);
  await assert.rejects(
    f.api.commitSiteWrites(f.DB, [
      f.DB.prepare(
        "UPDATE user_workbench_snapshots SET payload=? WHERE user_id=?",
      ).bind('{"marker":"synthetic-unsaved-input"}', ALICE),
    ]),
    (error) => error.code === "UNAVAILABLE" && error.status === 503,
  );
  assert.equal(
    await f.DB.prepare(
      "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
    )
      .bind(ALICE)
      .first("payload"),
    before,
  );
  assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, false);
});
