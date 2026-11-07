// Real local Miniflare D1 transactions; synthetic identities, no remote services.
import test from "node:test";
import assert from "node:assert/strict";
import { readOnlyReleaseSmoke } from "../scripts/release-smoke.mjs";
import { ALICE, OWNER } from "./fixtures/stage2-runtime-fixture.mjs";
import {
  fixture,
  maintained,
} from "./fixtures/ordinary-maintenance-fixture.mjs";

test("workspace handler emits bounded timing without changing account access", async (t) => {
  const f = await fixture(t);
  const authorized = await f.call("/api/local/data", { actor: ALICE });
  assert.equal(authorized.status, 200);
  assert.match(
    authorized.headers.get("Server-Timing"),
    /^handler;dur=\d+(?:\.\d{1,3})?$/,
  );
  assert.equal((await authorized.json()).account.id, ALICE);
  const anonymous = await f.call("/api/local/data");
  assert.equal(anonymous.status, 401);
  assert.match(
    anonymous.headers.get("Server-Timing"),
    /^handler;dur=\d+(?:\.\d{1,3})?$/,
  );
  assert.equal((await f.call("/auth/me")).headers.get("Server-Timing"), null);
});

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
test("release public GET probes never mint login challenges or mutate the real D1 handler", async (t) => {
  const f = await fixture(t);
  const sha = "1".repeat(40);
  const tables = (
    await f.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    ).all()
  ).results
    .map(({ name }) => name)
    .filter((name) => !name.startsWith("sqlite_") && !name.startsWith("_cf_"));
  for (const table of [
    "auth_users",
    "auth_sessions",
    "auth_rate_limits",
    "auth_form_tokens",
    "task_sync_state",
  ])
    assert.ok(tables.includes(table), table);
  const snapshot = async () =>
    Object.fromEntries(
      await Promise.all(
        tables.map(async (table) => [
          table,
          (
            await f.DB.prepare(
              `SELECT * FROM "${table.replaceAll('"', '""')}"`,
            ).all()
          ).results
            .map((row) => JSON.stringify(row))
            .sort(),
        ]),
      ),
    );
  const prepare = f.DB.prepare.bind(f.DB);
  for (const maintenance of [true, false]) {
    await f.setMaintenance(maintenance);
    const before = await snapshot();
    // Cross-RPC total_changes() also advances for isolated SELECT controls in
    // Miniflare (transaction/bookmark work is outside D1's per-query sample).
    // Assert actual SQL and all application rows, not that runtime counter.
    const statements = [];
    f.DB.prepare = (sql) => {
      statements.push(sql);
      assert.match(
        sql,
        /^\s*SELECT\b/i,
        "GET smoke must never prepare a write statement",
      );
      return prepare(sql);
    };
    try {
      const routes = [];
      const result = await readOnlyReleaseSmoke({
        expectedCommit: sha,
        maintenance,
        origin: "https://workbench.invalid",
        request: async (url, init) => {
          assert.equal(init.method, "GET");
          assert.equal(init.headers.Cookie, undefined);
          const path = new URL(url).pathname;
          routes.push(path);
          // The worker returns public build metadata before entering the DB
          // handler. All stateful routes below use the real configured D1 code.
          if (path === "/api/public/app-version")
            return Response.json({ commit: sha });
          return f.call(path);
        },
      });
      assert.equal(result.status, "passed");
      assert.deepEqual(routes, [
        "/api/public/app-version",
        "/api/public/maintenance",
        "/auth/me",
        "/",
      ]);
      assert.ok(statements.length > 0);
      // Error handlers must not swallow the instrumentation's rejection and
      // turn an attempted write into an expected maintenance 503.
      for (const sql of statements) assert.match(sql, /^\s*SELECT\b/i);
    } finally {
      f.DB.prepare = prepare;
    }
    assert.deepEqual(await snapshot(), before);
  }
});

test("ordinary D1 registration failure rolls back every account write without claiming maintenance", async (t) => {
  const f = await fixture(t);
  await f.setMaintenance(false);
  const input = await f.form("/auth/register", registration);
  const count = async () =>
    Promise.all(
      [
        "auth_users",
        "user_workbench_snapshots",
        "account_profiles",
        "auth_sessions",
      ].map((table) =>
        f.DB.prepare(`SELECT count(*) n FROM ${table}`).first("n"),
      ),
    );
  const before = await count();
  await f.run(`CREATE TRIGGER synthetic_registration_abort BEFORE INSERT ON auth_sessions
    WHEN EXISTS(SELECT 1 FROM auth_users WHERE id=NEW.user_id AND username='new_learner')
    BEGIN SELECT RAISE(ABORT,'SYNTHETIC_INTERNAL_DATABASE_DETAIL'); END`);
  const response = await f.call("/auth/register", input);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("X-Workbench-Maintenance"), null);
  assert.equal(response.headers.get("X-Workbench-Busy"), null);
  assert.equal(response.headers.get("Retry-After"), "1");
  const body = await response.text();
  assert.equal(JSON.parse(body).retryable, true);
  assert.match(body, /服务暂时不可用/);
  assert.doesNotMatch(
    body,
    /维护|SYNTHETIC_INTERNAL_DATABASE_DETAIL|SQLITE|TRIGGER/i,
  );
  assert.deepEqual(await count(), before);
  assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, false);
  await f.run("DROP TRIGGER synthetic_registration_abort");
  assert.equal(
    (
      await f.call(
        "/auth/register",
        await f.form("/auth/register", registration),
      )
    ).status,
    303,
  );
});

test("malformed maintenance still closes registration and a real owner can restore availability", async (t) => {
  const f = await fixture(t);
  await f.setMaintenance(false);
  const input = await f.form("/auth/register", registration);
  f.intercept(() =>
    f.run("UPDATE task_sync_state SET payload='{' WHERE id='site:maintenance'"),
  );
  const denied = await f.call("/auth/register", input);
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.get("X-Workbench-Maintenance"), "1");
  assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, true);
  assert.equal(
    await f.DB.prepare("SELECT COUNT(*) n FROM auth_users WHERE username=?")
      .bind(registration.username)
      .first("n"),
    0,
  );
  const me = await (await f.call("/auth/me", { actor: OWNER })).json();
  const restored = await f.call("/api/local/v2/admin/maintenance", {
    actor: OWNER,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-CSRF": me.csrfToken,
    },
    body: JSON.stringify({ ...maintained, enabled: false }),
  });
  assert.equal(restored.status, 200, await restored.clone().text());
  assert.equal((await restored.json()).enabled, false);
  const html = input.html;
  assert.match(html, /needsFreshForm=true;restore\('服务暂时不可用/);
  assert.match(html, /if\(needsFreshForm\)/);
});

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
  const fresh = await f.form("/auth/login", {});
  const retry = new URLSearchParams(input.body);
  retry.set("csrfToken", new URLSearchParams(fresh.body).get("csrfToken"));
  assert.equal(
    (await f.call("/auth/register", { ...fresh, body: retry.toString() }))
      .status,
    303,
  );
  const html = input.html;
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
      loginEmail: "owner_demo@example.invalid",
      password: "synthetic-account-only",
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

test("old admin sessions cannot read or change maintenance settings or bypass a closed site", async (t) => {
  const f = await fixture(t);
  const signed =
    "__Host-workbench=" +
    (await f.api.sessionToken(f.env.SESSION_SECRET, "admin"));
  const obsoleteLogin = await f.call(
    "/auth/login",
    await f.form("/auth/login", {
      loginEmail: "admin",
      password: "synthetic-admin-only",
    }),
  );
  assert.equal(obsoleteLogin.status, 401);
  // Exercise an existing legacy signed cookie and a fresh ordinary session.
  const login = await f.call(
    "/auth/login",
    await f.form("/auth/login", {
      loginEmail: "alice_demo@example.invalid",
      password: "synthetic-account-only",
    }),
  );
  assert.equal(login.status, 303);
  const opaque = login.headers.get("Set-Cookie").split(";")[0];
  for (const cookie of [signed, opaque]) {
    const me = await (await f.call("/auth/me", { cookie })).json();
    for (const enabled of [false, true]) {
      await f.setMaintenance(enabled);
      const before = await f.DB.prepare(
        "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
      ).first("payload");
      for (const method of ["GET", "POST"]) {
        const denied = await f.call("/api/local/v2/admin/maintenance", {
          cookie,
          method,
          ...(method === "POST"
            ? {
                body: JSON.stringify({ ...maintained, enabled: !enabled }),
                headers: {
                  "Content-Type": "application/json",
                  "X-Workbench-CSRF": me.csrfToken,
                },
              }
            : {}),
        });
        assert.equal(denied.status, 403);
      }
      assert.equal(
        await f.DB.prepare(
          "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
        ).first("payload"),
        before,
      );
    }
    await f.setMaintenance(true);
    await unavailable(await f.call("/", { cookie }));
    await unavailable(
      await f.call("/api/local/tasks/save", {
        cookie,
        method: "POST",
        body: "{}",
      }),
    );
  }
  // The only owner remains intact and can still inspect maintenance.
  assert.equal(
    (await f.call("/api/local/v2/admin/maintenance", { actor: OWNER })).status,
    200,
  );
});

test("cutover owner endpoint checks maintenance, CSRF, runtime version, evidence and lease", async (t) => {
  const f = await fixture(t);
  await f.setMaintenance(true);
  const handoff = {
    candidateId: crypto.randomUUID(),
    sourceSha: "a".repeat(40),
    backupSha256: "b".repeat(64),
    artifactId: "123",
    runId: "456",
    leaseOwner: "release:456",
  };
  const runtime = {
    versionId: handoff.candidateId,
    sourceSha: handoff.sourceSha,
  };
  const me = await (await f.call("/auth/me", { actor: OWNER })).json();
  const options = {
    actor: OWNER,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-CSRF": me.csrfToken,
    },
    body: JSON.stringify(handoff),
    runtime,
  };
  const path = "/api/local/v2/admin/dispatch-cutover";
  assert.equal((await f.call(path, { ...options, actor: ALICE })).status, 403);
  assert.equal(
    (
      await f.call(path, {
        ...options,
        headers: { "Content-Type": "application/json" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.call(path, {
        ...options,
        runtime: { ...runtime, versionId: crypto.randomUUID() },
      })
    ).status,
    503,
  );
  assert.equal((await f.call(path, options)).status, 503);
  await f.run(
    "CREATE TABLE IF NOT EXISTS study_writer_lease (id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  await f.run(
    "INSERT INTO study_writer_lease VALUES('study',?,?)",
    handoff.leaseOwner,
    Date.now() + 60000,
  );
  await f.run(
    "INSERT INTO task_sync_state VALUES('scan-cutover:release-evidence:v1:456',?)",
    JSON.stringify({ version: 1, ...handoff }),
  );
  f.intercept(() =>
    f.run(
      "UPDATE platform_owner SET revision='changed-during-cutover' WHERE singleton=1",
    ),
  );
  assert.equal((await f.call(path, options)).status, 503);
  assert.equal(
    await f.DB.prepare(
      "SELECT name FROM sqlite_schema WHERE type='trigger' AND name='model_dispatch_fence_update'",
    ).first(),
    null,
  );
  await f.run(
    "UPDATE platform_owner SET revision='synthetic-owner-1' WHERE singleton=1",
  );
  const response = await f.call(path, options);
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await response.json()).versionId, handoff.candidateId);
  assert.ok(
    await f.DB.prepare(
      "SELECT name FROM sqlite_schema WHERE type='trigger' AND name='model_dispatch_fence_update'",
    ).first(),
  );
});
