// Real local D1 + native sessions. Registry writes here model only the trusted
// workflow's server-side D1 action; no header, username or env flag grants it.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
  OWNER,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const state = {
  enabled: true,
  message: "正在升级",
  estimatedRestoreAt: "今晚 23:00",
  retryAfter: 30,
};
async function fixture(t, { fetchWire } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-assembly.ts";export * from "./cloud/access/site-maintenance.ts";export {sessionRole} from "./cloud/handler.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    r2Buckets: ["MATERIAL_ORIGINALS", "MATERIAL_CLEAN"],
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
    for (const sql of stage3SchemaPlan(name).statements) await f.run(sql);
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    SESSION_SECRET: "SYNTHETIC_ONLY",
    REGISTRATION_PASSWORD_HASH: await api.tokenHash("synthetic-register"),
    MATERIAL_ORIGINALS: f.r2.MATERIAL_ORIGINALS,
    MATERIAL_CLEAN: f.r2.MATERIAL_CLEAN,
  });
  if (fetchWire) {
    f.env.GRADER_API_KEY = "SYNTHETIC_CONTROLLED_WIRE";
    const policy = { ...api.RUNTIME_PLATFORM_BUDGET_POLICY };
    delete policy.intakeIds;
    delete policy.resourceScopes;
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      "stage2-budget:platform-ai-budget",
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: await api.requestHash(policy),
        revision: 0,
        reservations: [],
      }),
    );
  }
  const originalFetch = globalThis.fetch;
  let production;
  try {
    if (fetchWire) globalThis.fetch = fetchWire;
    production = await api.ensureConfiguredProductionRuntime(f.env);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const background = [];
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
  const dispatch = (req) =>
    api.withSiteMaintenanceRequest(req, f.env, api.sessionRole, () =>
      api.cloudRequest(req, f.env, (work) => background.push(work)),
    );
  const call = (path, options) => dispatch(request(path, options));
  const form = async (path, fields) => {
    // Registration now begins with email verification; the one-use form
    // challenge itself is shared with the native login form.
    const page = await call(path === "/auth/register" ? "/auth/login" : path);
    assert.equal(page.status, 200);
    const csrf = (await page.text()).match(
      /name="csrfToken" value="([a-f0-9]+)"/,
    )[1];
    return call(path, {
      method: "POST",
      cookie: page.headers.get("Set-Cookie").split(";")[0],
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...fields, csrfToken: csrf }).toString(),
    });
  };
  const native = async (actor, path, input) => {
    const req = await f.request(
      actor,
      path,
      input ? { method: "POST", input } : {},
    );
    req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    return dispatch(req);
  };
  const set = (value) =>
    f.run(
      "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      api.SITE_MAINTENANCE_KEY,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const register = (
    accountId = ALICE,
    expiresAt = new Date(Date.now() + 45 * 60_000).toISOString(),
  ) =>
    f.run(
      "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      api.RELEASE_SMOKE_KEY,
      JSON.stringify({ accountId, username: "release_smoke", expiresAt }),
    );
  const course = (name) => ({
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    name,
    academicYear: "2026-2027",
    term: "semester_1",
  });
  return {
    ...f,
    scopedRequest: f.request,
    production,
    background,
    api,
    request,
    dispatch,
    call,
    form,
    native,
    set,
    register,
    course,
  };
}

test("reserved smoke registration is rejected but trusted workflow native creation can log in during maintenance", async (t) => {
  const f = await fixture(t);
  const refused = await f.form("/auth/register", {
    username: "release_smoke",
    studentEmail: "synthetic@example.invalid",
    password: "synthetic-password",
    confirmPassword: "synthetic-password",
    registrationPassword: "synthetic-register",
  });
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /已保留/);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM auth_users WHERE username='release_smoke'",
      ).first()
    ).n,
    0,
  );
  await f.run(
    "UPDATE auth_users SET username='release_smoke',password_hash=?,student_email='smoke@nottingham.edu.cn' WHERE id=?",
    await f.api.hashPassword("synthetic-smoke-password"),
    ALICE,
  );
  await f.run(
    "UPDATE account_profiles SET display_username='release_smoke' WHERE user_id=?",
    ALICE,
  );
  await f.run(
    "CREATE TABLE verified_account_emails(user_id TEXT PRIMARY KEY,email TEXT NOT NULL,revision TEXT NOT NULL,verified_at INTEGER NOT NULL)",
  );
  await f.set(state);
  // A real native login remains reachable; without workflow registration its
  // matching name alone still cannot perform maintained business writes.
  const login = await f.form("/auth/login", {
    loginEmail: "smoke@nottingham.edu.cn",
    password: "synthetic-smoke-password",
  });
  assert.equal(login.status, 303, await login.clone().text());
  const cookie = login.headers.get("Set-Cookie").split(";")[0];
  const me = await f.call("/auth/me", { cookie });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).account.id, ALICE);
  const token = cookie.slice(cookie.indexOf("=") + 1);
  f.tokens.set(ALICE, token);
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("No registry"))).status,
    503,
  );
  await f.register(BOB);
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Wrong UUID"))).status,
    503,
  );
  assert.equal(
    (await f.native(BOB, "/courses", f.course("Wrong name"))).status,
    503,
  );
  await f.register(ALICE, new Date(Date.now() - 1000).toISOString());
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Expired registry"))).status,
    503,
  );
  await f.register("not-a-uuid");
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Invalid UUID"))).status,
    503,
  );
  await f.register();
  const forged = await f.scopedRequest(BOB, "/courses", {
    method: "POST",
    input: f.course("Forged smoke headers"),
    headers: { "X-Release-Smoke": ALICE, "X-Role": "platform_owner" },
  });
  forged.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(BOB));
  assert.equal((await f.dispatch(forged)).status, 503);
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Smoke own course"))).status,
    200,
  );
  assert.equal(
    (await f.native(ALICE, "/admin/maintenance", state)).status,
    403,
  );
  assert.equal(
    (await f.native(BOB, "/courses", f.course("Ordinary denied"))).status,
    503,
  );
  assert.equal(
    (await f.native(OWNER, "/courses", f.course("Owner acceptance"))).status,
    200,
  );
  assert.equal(
    (await (await f.call("/api/public/maintenance")).json()).enabled,
    true,
  );
  await f.run(
    "UPDATE auth_sessions SET expires_at=? WHERE token_hash=?",
    Date.now() - 1,
    await f.api.tokenHash(token),
  );
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Expired session"))).status,
    503,
  );
  assert.equal((await f.call("/auth/me", { cookie })).status, 401);
});

test("smoke registry revocation is rechecked inside writes and never opens maintenance globally", async (t) => {
  const f = await fixture(t);
  await f.run(
    "UPDATE auth_users SET username='release_smoke' WHERE id=?",
    ALICE,
  );
  await f.run(
    "UPDATE account_profiles SET display_username='release_smoke' WHERE user_id=?",
    ALICE,
  );
  await f.set(state);
  await f.register();
  const req = await f.scopedRequest(ALICE, "/courses", {
    method: "POST",
    input: f.course("Revoked while awaiting"),
  });
  req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
  await f.api.withSiteMaintenanceRequest(
    req,
    f.env,
    f.api.sessionRole,
    async () => {
      await f.api.assertMaintenanceOpen(f.DB);
      const checks = f.api.siteMaintenanceOpenChecks(f.DB);
      assert.equal(checks.length, 1);
      await f.run(
        "DELETE FROM task_sync_state WHERE id=?",
        f.api.RELEASE_SMOKE_KEY,
      );
      await assert.rejects(
        f.api.assertMaintenanceOpen(f.DB),
        (error) => error.code === "MAINTENANCE_CLOSED",
      );
      const result = await f.DB.prepare(checks[0].sql)
        .bind(...checks[0].bindings)
        .first();
      assert.equal(
        Object.values(result)[0],
        0,
        "captured transaction check re-reads the revoked registry",
      );
      return new Response("zero business writes");
    },
  );
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Revoked smoke"))).status,
    503,
  );
  assert.equal(
    (await f.native(BOB, "/courses", f.course("Still maintained"))).status,
    503,
  );
  await f.register();
  // Current username/session/lifecycle are part of every transaction check.
  await f.run(
    "UPDATE auth_users SET username='retired_smoke' WHERE id=?",
    ALICE,
  );
  await f.run(
    "UPDATE account_profiles SET display_username='retired_smoke' WHERE user_id=?",
    ALICE,
  );
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Renamed account"))).status,
    503,
  );
  await f.run(
    "UPDATE auth_users SET username='release_smoke' WHERE id=?",
    ALICE,
  );
  await f.run(
    "UPDATE account_profiles SET display_username='release_smoke' WHERE user_id=?",
    ALICE,
  );
  await f.run(
    "INSERT INTO account_lifecycle(user_id,state,revision,updated_at) VALUES(?,'deactivated',?,?)",
    ALICE,
    crypto.randomUUID(),
    new Date().toISOString(),
  );
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Deactivated account"))).status,
    503,
  );
  assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, true);
});

test("candidate advancement requires maintenance, registered smoke identity, csrf and candidate route", async (t) => {
  const f = await fixture(t);
  await f.run(
    "UPDATE auth_users SET username='release_smoke' WHERE id=?",
    ALICE,
  );
  await f.run(
    "UPDATE account_profiles SET display_username='release_smoke' WHERE user_id=?",
    ALICE,
  );
  await f.set(state);
  await f.register();
  const intakeId = crypto.randomUUID();
  const operationId = crypto.randomUUID(),
    runId = "123",
    leaseOwner = "test:123",
    versionId = crypto.randomUUID(),
    sourceSha = "a".repeat(40);
  const binding = { runId, leaseOwner, candidateId: versionId, sourceSha };
  await f.run(
    "CREATE TABLE IF NOT EXISTS material_large_upload_operations(owner_id TEXT,operation_id TEXT,payload TEXT)",
  );
  await f.run(
    "INSERT INTO material_large_upload_operations(owner_id,operation_id,payload) VALUES(?,?,?)",
    ALICE,
    operationId,
    JSON.stringify({ publishedIntakeId: intakeId }),
  );
  await f.run(
    "INSERT INTO study_writer_lease(id,owner,expires_at) VALUES('study',?,?)",
    leaseOwner,
    Date.now() + 60000,
  );
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    `scan-cutover:release-evidence:v1:${runId}`,
    JSON.stringify(binding),
  );
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    `range-candidate:run:${runId}`,
    JSON.stringify({
      ...binding,
      accountId: ALICE,
      operationId,
      state: "active",
    }),
  );
  const calls = [];
  let expireDuring = false;
  async function upload(candidateRequest, op = operationId) {
    const req = await f.scopedRequest(ALICE, "/intake/large-start", {
      method: "POST",
      input: { operationId: op },
    });
    req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
    req.headers.set("X-Range-Acceptance-Run", runId);
    req.headers.set("X-Range-Acceptance-Lease", leaseOwner);
    return f.api.withSiteMaintenanceRequest(
      req,
      f.env,
      f.api.sessionRole,
      async () => {
        assert.equal((await f.api.siteMaintenanceOpenChecks(f.DB)).length, 1);
        calls.push(["upload", op]);
        return new Response("candidate upload");
      },
      { candidateRequest, versionId, sourceSha },
    );
  }
  assert.notEqual((await upload(false)).status, 200);
  assert.notEqual((await upload(true, crypto.randomUUID())).status, 200);
  assert.equal((await upload(true)).status, 200);
  await f.run(
    "UPDATE task_sync_state SET payload=json_set(payload, '$.state', 'complete') WHERE id=?",
    `range-candidate:run:${runId}`,
  );
  assert.notEqual((await upload(true)).status, 200);
  await f.run(
    "UPDATE task_sync_state SET payload=json_set(payload, '$.state', 'active') WHERE id=?",
    `range-candidate:run:${runId}`,
  );
  await f.set({ ...state, enabled: false });
  assert.notEqual((await upload(true)).status, 200);
  await f.set(state);
  assert.deepEqual(calls, [["upload", operationId]]);
  calls.length = 0;
  async function invoke(
    actor,
    candidateRequest = true,
    badCsrf = false,
    change = {},
  ) {
    const req = await f.scopedRequest(actor, "/intake/candidate-advance", {
      method: "POST",
      input: { intakeId, operationId, runId, leaseOwner, ...change },
    });
    req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    if (badCsrf) req.headers.set("X-Workbench-CSRF", "invalid");
    return f.api.withSiteMaintenanceRequest(
      req,
      f.env,
      f.api.sessionRole,
      async () => new Response("unexpected", { status: 418 }),
      {
        candidateRequest,
        versionId,
        sourceSha,
        advanceCandidate: async (owner, id) => {
          if (expireDuring) {
            const checks = f.api.siteMaintenanceOpenChecks(f.DB);
            await f.run(
              "UPDATE study_writer_lease SET expires_at=? WHERE id='study'",
              Date.now() - 1,
            );
            const value = await f.DB.prepare(checks[0].sql)
              .bind(...checks[0].bindings)
              .first();
            assert.equal(Object.values(value)[0], 0);
            await f.api.assertMaintenanceOpen(f.DB);
          }
          calls.push([owner, id]);
          return [id];
        },
      },
    );
  }
  assert.notEqual((await invoke(BOB)).status, 200);
  assert.notEqual((await invoke(ALICE, false)).status, 200);
  assert.notEqual((await invoke(ALICE, true, true)).status, 200);
  assert.notEqual(
    (await invoke(ALICE, true, false, { intakeId: crypto.randomUUID() }))
      .status,
    200,
  );
  assert.notEqual(
    (await invoke(ALICE, true, false, { operationId: crypto.randomUUID() }))
      .status,
    200,
  );
  assert.deepEqual(calls, []);
  assert.equal((await invoke(ALICE)).status, 200);
  assert.deepEqual(calls, [[ALICE, intakeId]]);
  const originalId = crypto.randomUUID(),
    chunk = new Uint8Array(1_000_000).fill(42),
    hasher = createHash("sha256");
  for (let i = 0; i < 100; i++) hasher.update(chunk);
  const materialVersionId = crypto.randomUUID(),
    digest = hasher.digest("hex"),
    revision = crypto.randomUUID(),
    retentionUntil = "2030-01-01T00:00:00.000Z";
  await f.run(
    "INSERT INTO material_intakes(intake_id,owner_id,state,revision,attempt,retention_until,payload) VALUES(?,?,'committed',?,0,?,?)",
    intakeId,
    ALICE,
    revision,
    retentionUntil,
    JSON.stringify({
      ownerId: ALICE,
      autoProcess: { uploadOperationId: operationId },
      status: {
        intakeId,
        state: "committed",
        revision,
        attempt: 0,
        retentionUntil,
        receipt: {
          materialVersionId,
          originalId,
          serverSha256: digest,
          byteLength: 100000000,
        },
      },
    }),
  );
  const sendReceipt = async (changes = {}, candidateRequest = true) => {
    const req = await f.scopedRequest(ALICE, "/intake/candidate-receipt", {
      method: "POST",
      input: {
        runId,
        leaseOwner,
        operationId,
        intakeId,
        materialVersionId,
        originalSha256: digest,
        uploadBytes: 100000000,
        archived: true,
        retrieved: true,
        ...changes,
      },
    });
    req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
    return f.api.withSiteMaintenanceRequest(
      req,
      f.env,
      f.api.sessionRole,
      async () => new Response("unexpected", { status: 418 }),
      { candidateRequest, versionId, sourceSha },
    );
  };
  assert.notEqual(
    (await sendReceipt({ originalSha256: "c".repeat(64) })).status,
    200,
  );
  assert.notEqual((await sendReceipt({}, false)).status, 200);
  assert.notEqual((await sendReceipt()).status, 200);
  const originalRequest = new Request(
    `https://workbench.invalid/api/local/v2/materials/original?originalId=${originalId}`,
    {
      headers: {
        Cookie: "__Host-workbench=" + f.tokens.get(ALICE),
        "X-Range-Acceptance-Run": runId,
        "X-Range-Acceptance-Lease": leaseOwner,
        "X-Range-Acceptance-Operation": operationId,
      },
    },
  );
  let remaining = 100;
  const originalResponse = await f.api.withSiteMaintenanceRequest(
    originalRequest,
    f.env,
    f.api.sessionRole,
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (remaining-- > 0) controller.enqueue(chunk);
            else controller.close();
          },
        }),
        { headers: { "Content-Length": "100000000" } },
      ),
    { candidateRequest: true, versionId, sourceSha },
  );
  assert.equal(originalResponse.status, 200);
  const reader = originalResponse.body.getReader();
  let count = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    count += part.value.byteLength;
  }
  assert.equal(count, 100000000);
  assert.equal((await sendReceipt()).status, 200);
  const receiptRow = await f.DB.prepare(
    "SELECT payload FROM task_sync_state WHERE id=?",
  )
    .bind(`range-candidate:receipt:${runId}`)
    .first();
  assert.equal(JSON.parse(receiptRow.payload).originalSha256, digest);
  expireDuring = true;
  assert.notEqual((await invoke(ALICE)).status, 200);
  assert.equal(calls.length, 1);
  await f.run(
    "DELETE FROM task_sync_state WHERE id=?",
    f.api.RELEASE_SMOKE_KEY,
  );
  assert.notEqual((await invoke(ALICE)).status, 200);
  assert.equal(calls.length, 1);
  await f.set({ ...state, enabled: false });
  assert.notEqual((await invoke(ALICE)).status, 200);
  assert.equal(calls.length, 1);
});

test("registered provest owner advances only its exact candidate operation", async (t) => {
  const f = await fixture(t);
  await f.run("UPDATE auth_users SET username='provest' WHERE id=?", OWNER);
  await f.run(
    "UPDATE account_profiles SET display_username='provest' WHERE user_id=?",
    OWNER,
  );
  await f.set(state);
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    f.api.RELEASE_SMOKE_KEY,
    JSON.stringify({
      accountId: OWNER,
      username: "provest",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
  );
  const intakeId = crypto.randomUUID(),
    operationId = crypto.randomUUID(),
    runId = "123",
    leaseOwner = "test:123",
    versionId = crypto.randomUUID(),
    sourceSha = "a".repeat(40);
  const binding = { runId, leaseOwner, candidateId: versionId, sourceSha };
  await f.run(
    "CREATE TABLE IF NOT EXISTS material_large_upload_operations(owner_id TEXT,operation_id TEXT,payload TEXT)",
  );
  await f.run(
    "INSERT INTO material_large_upload_operations VALUES(?,?,?)",
    OWNER,
    operationId,
    JSON.stringify({ publishedIntakeId: intakeId }),
  );
  await f.run(
    "INSERT INTO study_writer_lease(id,owner,expires_at) VALUES('study',?,?)",
    leaseOwner,
    Date.now() + 60000,
  );
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    `scan-cutover:release-evidence:v1:${runId}`,
    JSON.stringify(binding),
  );
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    `range-candidate:run:${runId}`,
    JSON.stringify({
      ...binding,
      accountId: OWNER,
      operationId,
      state: "active",
    }),
  );
  let calls = 0;
  let uploads = 0;
  let revokeDuringAdvance = false;
  const upload = async (op = operationId) => {
    const req = await f.scopedRequest(OWNER, "/intake/large-start", {
      method: "POST",
      input: { operationId: op },
    });
    req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(OWNER));
    req.headers.set("X-Range-Acceptance-Run", runId);
    req.headers.set("X-Range-Acceptance-Lease", leaseOwner);
    return f.api.withSiteMaintenanceRequest(
      req,
      f.env,
      f.api.sessionRole,
      async () => {
        uploads++;
        return new Response("ok");
      },
      { candidateRequest: true, versionId, sourceSha },
    );
  };
  const invoke = async (actor, candidateRequest, op = operationId) => {
    const req = await f.scopedRequest(actor, "/intake/candidate-advance", {
      method: "POST",
      input: { intakeId, operationId: op, runId, leaseOwner },
    });
    req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    req.headers.set("X-Range-Acceptance-Run", runId);
    req.headers.set("X-Range-Acceptance-Lease", leaseOwner);
    return f.api.withSiteMaintenanceRequest(
      req,
      f.env,
      f.api.sessionRole,
      async () => new Response("unexpected", { status: 418 }),
      {
        candidateRequest,
        versionId,
        sourceSha,
        advanceCandidate: async (owner, id) => {
          if (revokeDuringAdvance) {
            const checks = f.api.siteMaintenanceOpenChecks(f.DB);
            await f.run(
              "UPDATE platform_owner SET user_id=? WHERE singleton=1",
              BOB,
            );
            const value = await f.DB.prepare(checks[0].sql)
              .bind(...checks[0].bindings)
              .first();
            assert.equal(Object.values(value)[0], 0);
            await f.api.assertMaintenanceOpen(f.DB);
          }
          calls++;
          assert.equal(owner, OWNER);
          return [id];
        },
      },
    );
  };
  assert.equal((await upload()).status, 200);
  assert.notEqual((await upload(crypto.randomUUID())).status, 200);
  assert.equal((await invoke(OWNER, true)).status, 200);
  assert.notEqual((await invoke(OWNER, true, crypto.randomUUID())).status, 200);
  assert.notEqual((await invoke(OWNER, false)).status, 200);
  assert.notEqual((await invoke(BOB, true)).status, 200);
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    "release:large-container-provision:v1",
    JSON.stringify({
      phase: "activation-live-unverified",
      sourceSha,
      activationVersionId: versionId,
      activationRunId: runId,
      activationOwner: leaseOwner,
    }),
  );
  await f.set({ ...state, enabled: false });
  assert.equal((await upload()).status, 200);
  assert.equal((await invoke(OWNER, true)).status, 200);
  assert.notEqual((await invoke(BOB, true)).status, 200);
  await f.run(
    "UPDATE task_sync_state SET payload=? WHERE id=?",
    JSON.stringify({
      phase: "activation-live-unverified",
      sourceSha,
      activationVersionId: crypto.randomUUID(),
      activationRunId: runId,
      activationOwner: leaseOwner,
    }),
    "release:large-container-provision:v1",
  );
  assert.notEqual((await upload()).status, 200);
  await f.set(state);
  revokeDuringAdvance = true;
  assert.notEqual((await invoke(OWNER, true)).status, 200);
  await f.run("UPDATE platform_owner SET user_id=? WHERE singleton=1", OWNER);
  await f.run(
    "DELETE FROM task_sync_state WHERE id=?",
    f.api.RELEASE_SMOKE_KEY,
  );
  assert.notEqual((await invoke(OWNER, true)).status, 200);
  assert.notEqual((await upload()).status, 200);
  assert.equal(calls, 2);
  assert.equal(uploads, 2);
  assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, true);
});

test("malformed maintenance state closes ordinary writes while native owner can repair it with normal CSRF", async (t) => {
  const f = await fixture(t);
  for (const broken of [
    "{broken",
    JSON.stringify({ enabled: "false" }),
    JSON.stringify({ ...state, retryAfter: -1 }),
  ]) {
    await f.set(broken);
    assert.equal(
      (await f.native(BOB, "/courses", f.course("Corrupt state"))).status,
      503,
    );
    const page = await f.call("/");
    assert.equal(page.status, 503);
    assert.match(page.headers.get("Content-Type"), /text\/html;charset=utf-8/);
    assert.match(await page.text(), /网站正在升级/);
    const invalid = await f.scopedRequest(OWNER, "/admin/maintenance", {
      method: "POST",
      input: state,
    });
    invalid.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(OWNER));
    invalid.headers.delete("X-Workbench-CSRF");
    assert.equal((await f.dispatch(invalid)).status, 403);
    const repaired = await f.native(OWNER, "/admin/maintenance", {
      ...state,
      enabled: false,
    });
    assert.equal(repaired.status, 200);
    assert.equal((await repaired.json()).enabled, false);
    assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, false);
  }
});

test("smoke upload advances in validated foreground requests while scheduler remains closed", async (t) => {
  const sends = [];
  const f = await fixture(t, {
    fetchWire: async (url, init) => {
      assert.equal(url, "https://api.deepseek.com/chat/completions");
      const input = JSON.parse(
        JSON.parse(JSON.parse(init.body).messages[1].content).source,
      );
      sends.push(input);
      const output = {
        schemaVersion: "unnc-stage2-v1",
        classification: {
          courseId: input.courses[0].courseId,
          academicYear: input.courses[0].academicYear,
          term: input.courses[0].term,
          officialWeek: null,
          materialType: "lecture",
          title: "Synthetic smoke source",
          confidence: "high",
          evidence: [{ page: 1, excerpt: input.extractedPages[0].text }],
        },
        tasks: [],
        warnings: [],
        recallQuestions: [
          {
            prompt: "Explain the opportunity cost of a choice.",
            sources: [{ page: 1, excerpt: input.extractedPages[0].text }],
          },
        ],
      };
      return Response.json({
        model: "deepseek-flash",
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: JSON.stringify(output) },
          },
        ],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 10,
          total_tokens: 1010,
        },
      });
    },
  });
  await f.run("DELETE FROM course_catalog");
  await f.run(
    "UPDATE auth_users SET username='release_smoke' WHERE id=?",
    ALICE,
  );
  await f.run(
    "UPDATE account_profiles SET display_username='release_smoke' WHERE user_id=?",
    ALICE,
  );
  await f.set(state);
  await f.register();
  assert.equal(
    (await f.native(ALICE, "/courses", f.course("Own smoke source"))).status,
    200,
  );
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic-smoke.pdf");
  form.set(
    "file",
    new Blob([
      textPdf(
        "Opportunity cost is the value of the next best alternative forgone when a choice is made.",
      ),
    ]),
    "synthetic-smoke.pdf",
  );
  const req = await f.scopedRequest(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  req.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
  f.env.ROUTINE_FIRE = {
    idFromName: (name) => name,
    get() {
      return { async scheduleAutomaticUploads() {} };
    },
  };
  const uploaded = await f.dispatch(req);
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const status = await uploaded.json();
  assert.ok(
    f.background.length >= 1,
    "request-driven upload waitUntil scheduler wake requires ROUTINE_FIRE",
  );
  await Promise.all(f.background.splice(0));
  assert.equal(sends.length, 0);
  const operation = (current, operationId = crypto.randomUUID()) => ({
    contractVersion: "unnc-stage2-v1",
    operationId,
    intakeId: current.intakeId,
    expectedRevision: current.revision,
  });
  const parsedResponse = await f.native(
    ALICE,
    "/intake/draft",
    operation(status),
  );
  assert.equal(parsedResponse.status, 200, await parsedResponse.clone().text());
  const parsed = await parsedResponse.json();
  assert.equal(parsed.modelJob.state, "queued");
  assert.equal(sends.length, 0);
  const generated = await f.native(
    ALICE,
    "/intake/draft",
    operation(parsed, parsed.modelJob.operationId),
  );
  assert.equal(generated.status, 200, await generated.clone().text());
  assert.deepEqual(
    await generated.json(),
    await (
      await f.native(
        ALICE,
        "/intake/draft",
        operation(parsed, parsed.modelJob.operationId),
      )
    ).json(),
  );
  const draft = await (
    await f.native(ALICE, "/intake/status?intakeId=" + status.intakeId)
  ).json();
  assert.equal(draft.modelJob.state, "complete", JSON.stringify(draft));
  assert.equal(sends.length, 1);
  const confirm = await f.native(
    ALICE,
    "/intake/confirm",
    f.confirmation(draft),
  );
  assert.equal(confirm.status, 200, await confirm.clone().text());
  const receipt = await confirm.json();
  const questions = await f.native(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId,
  );
  assert.equal(questions.status, 200);
  assert.equal((await questions.json()).provenance, "private_original");
  assert.equal(
    (await f.native(BOB, "/courses", f.course("Ordinary remains closed")))
      .status,
    503,
  );
  await assert.rejects(
    f.production.reconcile(false),
    (error) => error.code === "MAINTENANCE_CLOSED",
  );
  assert.equal((await f.api.readSiteMaintenance(f.DB)).enabled, true);
});
