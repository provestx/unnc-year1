// Disposable local D1/R2 regression coverage. Live production checks are recorded
// separately by the read-only GitHub diagnosis workflow.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
  OWNER,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { largeUploadSchemaPlan } from "../scripts/large-upload-schema-plan.mjs";
import { COURSE, textPdf } from "./fixtures/stage2-dataset.mjs";

const r2Buckets = ["MATERIAL_ORIGINALS", "MATERIAL_CLEAN"];
// Freeze the runtime day while keeping seeded session expiry aligned with D1's
// independent wall clock; a historical timestamp would expire real SQL sessions.
const fixedNow = Date.now();
const observeBucket = (bucket, onCall) =>
  new Proxy(bucket, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args) => {
        onCall(key, args);
        return value.apply(target, args);
      };
    },
  });
async function bucketSnapshot(bucket) {
  const listed = await bucket.list();
  assert.equal(listed.truncated, false);
  return Promise.all(
    listed.objects.map(async ({ key }) => [
      key,
      [...new Uint8Array(await (await bucket.get(key)).arrayBuffer())],
    ]),
  );
}

const apiFor = (t) =>
  stage2Api(t, {
    additionalExports:
      'export * from "./cloud/access/site-maintenance.ts";export * from "./cloud/production-assembly.ts";export * from "./cloud/production-model-ports.ts";export * from "./cloud/model-domain-bridges.ts";export * from "./cloud/production-deepseek.ts";export * from "./cloud/model-request-proof.ts";export {hasNativeAccountPolicy} from "./cloud/accounts.ts";export {sessionRole} from "./cloud/handler.ts";export {createProductionRangeInfrastructure} from "./cloud/production-range-infrastructure.ts";',
  });
const setting = (enabled) => ({
  enabled,
  message: "正在更新，稍后恢复。",
  estimatedRestoreAt: "今天 22:00（北京时间）",
  retryAfter: 30,
});

test("D1 account identity remains read-only when reviewed AI assembly is unavailable", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    r2Buckets,
  });
  await learningSchema(f);
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    ACCOUNTS_ENABLED: "true",
    MODEL_PROVIDER: "openai",
    OPENAI_REVIEW_SOURCE_REVISION: "a".repeat(40),
    MATERIAL_ORIGINALS: f.r2.MATERIAL_ORIGINALS,
    MATERIAL_CLEAN: undefined,
  });
  await assert.rejects(
    api.ensureConfiguredProductionRuntime(f.env, "b".repeat(40)),
  );
  assert.equal(api.stage2Runtime(f.env), undefined);
  const request = (
    path = "/api/local/v2/me",
    token = "v2." + "1".repeat(64),
    method = "GET",
  ) =>
    new Request("https://synthetic.invalid" + path, {
      method,
      headers: token ? { Cookie: "__Host-workbench=" + token } : {},
    });
  const call = (path, token, method) =>
    api.stage2PublicRequest(request(path, token, method), f.env);
  const old = Date.now() - 120000;
  await f.run(
    "UPDATE auth_sessions SET last_seen_at=? WHERE user_id=?",
    old,
    ALICE,
  );
  let reply = await call();
  assert.equal(reply.status, 200, await reply.clone().text());
  const me = await reply.json();
  assert.equal(me.accountId, ALICE);
  assert.equal(me.dataOwner, ALICE);
  await f.run(
    "CREATE TABLE IF NOT EXISTS registration_email_invites (claimed_by TEXT, verified_at TEXT)",
  );
  const viaHandler = await api.cloudRequest(request(), f.env);
  assert.equal(viaHandler.status, 200, await viaHandler.clone().text());
  assert.equal((await viaHandler.json()).accountId, ALICE);
  assert.equal(reply.headers.get("Cache-Control"), "private, no-store");
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT last_seen_at FROM auth_sessions WHERE user_id=?",
      )
        .bind(ALICE)
        .first()
    ).last_seen_at,
    old,
  );
  await f.run(
    "INSERT INTO registration_email_invites(claimed_by,verified_at) VALUES(?,NULL)",
    ALICE,
  );
  assert.equal((await api.cloudRequest(request(), f.env)).status, 403);
  await f.run(
    "DELETE FROM registration_email_invites WHERE claimed_by=?",
    ALICE,
  );
  assert.equal((await call("/api/local/v2/me", "")).status, 401);
  assert.equal(
    (await call("/api/local/v2/me", "v2." + "f".repeat(64))).status,
    401,
  );
  reply = await call("/api/local/v2/me", "v2." + "2".repeat(64));
  assert.equal((await reply.json()).accountId, BOB);
  assert.notEqual((await call("/api/local/v2/me?extra=1")).status, 200);
  assert.equal((await call("/api/local/v2/me", undefined, "POST")).status, 503);
  assert.equal((await call("/api/local/v2/learning/history")).status, 503);
  await f.run(
    "INSERT INTO account_lifecycle(user_id,state,revision,updated_at) VALUES(?,'deactivated',?,?)",
    ALICE,
    crypto.randomUUID(),
    new Date().toISOString(),
  );
  assert.notEqual((await call()).status, 200);
  await f.run("DELETE FROM account_lifecycle WHERE user_id=?", ALICE);
  await f.run(
    "UPDATE auth_sessions SET expires_at=? WHERE user_id=?",
    Date.now() - 1000,
    ALICE,
  );
  assert.notEqual((await call()).status, 200);
});
async function learningSchema(f) {
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
    "0012-ai-daily-usage.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements) await f.run(sql);
}

test("D1 maintenance immediately rejects ordinary writes, preserves reads and permits only current server administrators", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", ownerPreview: true });
  api.bindSiteMaintenance(f.DB);
  const call = async (
    actor,
    path,
    options = {},
    work = async () => new Response("allowed"),
  ) =>
    api.withSiteMaintenanceRequest(
      await f.request(actor, path, options),
      f.env,
      api.sessionRole,
      work,
    );
  assert.equal((await call(ALICE, "/tasks", { method: "POST" })).status, 200);
  const changed = await call(OWNER, "/admin/maintenance", {
    method: "POST",
    input: setting(true),
  });
  assert.equal(changed.status, 200);
  const denied = await call(ALICE, "/tasks", {
    method: "POST",
    headers: { "X-Role": "admin" },
  });
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.get("Retry-After"), "30");
  assert.equal((await denied.json()).error.code, "UNAVAILABLE");
  assert.equal((await call(ALICE, "/me")).status, 200);
  assert.equal(
    (
      await call(OWNER, "/tasks", { method: "POST" }, async () => {
        await api.assertMaintenanceOpen(f.DB);
        return new Response("admin");
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(ALICE, "/admin/maintenance", {
        method: "POST",
        input: setting(false),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(OWNER, "/admin/maintenance", {
        method: "POST",
        input: setting(false),
        headers: { "X-Workbench-CSRF": "forged" },
      })
    ).status,
    403,
  );
  await f.run("DELETE FROM platform_owner");
  assert.equal((await call(OWNER, "/tasks", { method: "POST" })).status, 503);
  await f.run(
    "UPDATE task_sync_state SET payload=? WHERE id=?",
    JSON.stringify(setting(false)),
    api.SITE_MAINTENANCE_KEY,
  );
  assert.equal((await call(ALICE, "/tasks", { method: "POST" })).status, 200);
});

test("maintenance keeps the admin login route reachable, does not touch ordinary sessions, and gives UTF-8 maintenance pages", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", ownerPreview: true });
  api.bindSiteMaintenance(f.DB);
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    api.SITE_MAINTENANCE_KEY,
    JSON.stringify(setting(true)),
  );
  const before = Date.now() - 120000;
  await f.run("UPDATE auth_sessions SET last_seen_at=?", before);
  const request = await f.request(ALICE, "/auth/me");
  const identity = await api.withSiteMaintenanceRequest(
    request,
    f.env,
    api.sessionRole,
    () => api.resolveAccountIdentity(f.env, request, api.sessionRole),
  );
  assert.equal(identity.id, ALICE);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT last_seen_at FROM auth_sessions WHERE user_id=?",
      )
        .bind(ALICE)
        .first()
    ).last_seen_at,
    before,
  );
  const login = await api.withSiteMaintenanceRequest(
    new Request(f.origin + "/auth/login"),
    f.env,
    api.sessionRole,
    () => api.cloudRequest(new Request(f.origin + "/auth/login"), f.env),
  );
  assert.equal(login.status, 200);
  const loginHtml = await login.text();
  assert.match(loginHtml, /<form\s+method="post"\s+action="\/auth\/login"/);
  assert.match(loginHtml, /<input[^>]+type="password"/);
  const page = await api.withSiteMaintenanceRequest(
    new Request(f.origin + "/"),
    f.env,
    api.sessionRole,
    async () => {
      assert.fail("ordinary shell must be hidden");
    },
  );
  assert.equal(page.status, 503);
  assert.match(page.headers.get("Content-Type"), /charset=utf-8/i);
  const html = await page.text();
  assert.match(html, /网站正在升级，预计今天 22:00（北京时间）恢复/);
  assert.match(html, /正在更新/);
});

test("maintenance preserves older settings and escapes the owner's recovery text", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", ownerPreview: true });
  api.bindSiteMaintenance(f.DB);
  const old = setting(true);
  delete old.estimatedRestoreAt;
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
    api.SITE_MAINTENANCE_KEY,
    JSON.stringify(old),
  );
  assert.equal(
    (await api.readSiteMaintenance(f.DB)).estimatedRestoreAt,
    "稍后",
  );
  const response = api.siteMaintenanceResponse(
    {
      ...setting(true),
      estimatedRestoreAt: '<script>alert("x")</script>',
      message: "<b>维护说明</b>",
    },
    true,
  );
  const html = await response.text();
  assert.doesNotMatch(html, /<script>|<b>/);
  assert.match(html, /预计&lt;script&gt;/);
});

test("maintenance setting refuses an owner revoked while the request body is read", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, { api, runtime: "D1", ownerPreview: true });
  api.bindSiteMaintenance(f.DB);
  const request = await f.request(OWNER, "/admin/maintenance", {
    method: "POST",
    input: setting(true),
  });
  const readBody = request.text.bind(request);
  request.text = async () => {
    const body = await readBody();
    await f.run("DELETE FROM platform_owner");
    return body;
  };
  const response = await api.withSiteMaintenanceRequest(
    request,
    f.env,
    api.sessionRole,
    async () => new Response("must not reach handler"),
  );
  assert.equal(response.status, 403);
  assert.equal((await api.readSiteMaintenance(f.DB)).enabled, false);
});

test("configured production runtime constructs without reading any R2 release record or modifying existing maintenance epochs", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    r2Buckets,
  });
  await learningSchema(f);
  await f.run(
    "INSERT INTO release_maintenance(singleton,state,revision,manifest_hash,deployment_revision,receipt_state,operation_id,request_hash,receipt) VALUES(1,'open',?,NULL,'retained-1-0','confirmed',?,?,?)",
    crypto.randomUUID(),
    crypto.randomUUID(),
    "a".repeat(64),
    "{}",
  );
  const retainedMaintenance = await f.DB.prepare(
    "SELECT * FROM release_maintenance",
  ).first();
  const bucketCalls = [];
  const observe = (bucket) =>
    observeBucket(bucket, (key, args) => bucketCalls.push([key, ...args]));
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    MATERIAL_ORIGINALS: observe(f.r2.MATERIAL_ORIGINALS),
    MATERIAL_CLEAN: observe(f.r2.MATERIAL_CLEAN),
  });
  const runtime = await api.ensureConfiguredProductionRuntime(f.env);
  assert.equal(api.stage2Runtime(f.env), runtime);
  assert.equal(await api.ensureConfiguredProductionRuntime(f.env), runtime);
  assert.equal(
    (
      await f.DB.prepare("SELECT COUNT(*) n FROM task_sync_state WHERE id=?")
        .bind(api.SITE_MAINTENANCE_KEY)
        .first()
    ).n,
    0,
  );
  assert.equal(api.hasReleaseMaintenance(f.DB), false);
  assert.equal(api.hasNativeAccountPolicy(f.DB), true);
  assert.deepEqual(
    bucketCalls,
    [],
    "construction never calls either real R2 bucket",
  );
  assert.deepEqual(
    await f.DB.prepare("SELECT * FROM release_maintenance").first(),
    retainedMaintenance,
  );
});

test("configured range runtime fails closed without infrastructure and shares the same reviewed image renderer", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    r2Buckets,
  });
  await learningSchema(f);
  for (const sql of largeUploadSchemaPlan().statements) await f.run(sql);
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    MATERIAL_ORIGINALS: f.r2.MATERIAL_ORIGINALS,
    MATERIAL_CLEAN: f.r2.MATERIAL_CLEAN,
    LARGE_UPLOADS_ENABLED: "true",
    LARGE_RANGE_UPLOADS_ENABLED: "true",
    LARGE_OFFICE_UPLOADS_ENABLED: "true",
    LARGE_IMAGE_UPLOADS_ENABLED: "true",
  });
  await assert.rejects(
    api.ensureConfiguredProductionRuntime(f.env),
    /Range upload infrastructure unavailable/,
  );
  assert.equal(api.stage2Runtime(f.env), undefined);
  const pdfModule = Uint8Array.of(1, 2),
    pdfWorker = Uint8Array.of(3, 4);
  const infrastructure = await api.createProductionRangeInfrastructure({
    bucket: f.env.MATERIAL_ORIGINALS,
    browserBinding: {},
    async launch() {
      throw Error("no render on construction");
    },
    pdfAssets: {
      pdfModule,
      pdfWorker,
      pdfModuleSha256: await api.bytesHash(pdfModule),
      pdfWorkerSha256: await api.bytesHash(pdfWorker),
    },
  });
  assert.equal(infrastructure.writerGuard, undefined);
  const imageRenderer = infrastructure.imageRenderer;
  const runtime = await api.ensureConfiguredProductionRuntime(
    f.env,
    undefined,
    infrastructure,
  );
  assert.equal(api.stage2Runtime(f.env), runtime);
  const operationId = crypto.randomUUID();
  const start = await f.request(ALICE, "/intake/large-start", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId,
      filename: "synthetic.pdf",
      byteLength: 3,
      originalSha256: "a".repeat(64),
      courseId: COURSE.courseId,
      generateExercises: false,
      reviewBeforeArchive: true,
    },
  });
  start.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
  const started = await runtime.request(start);
  assert.equal(started.status, 200, await started.clone().text());
  assert.equal((await started.json()).state, "uploading");
  const other = await f.request(
    BOB,
    "/intake/large-status?operationId=" + operationId,
  );
  other.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(BOB));
  assert.equal((await runtime.request(other)).status, 404);
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES('site:maintenance',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    JSON.stringify(setting(true)),
  );
  const closed = await f.request(ALICE, "/intake/large-start", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      filename: "closed.pdf",
      byteLength: 3,
      originalSha256: "a".repeat(64),
      courseId: COURSE.courseId,
      generateExercises: false,
      reviewBeforeArchive: true,
    },
  });
  closed.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
  assert.equal((await runtime.request(closed)).status, 503);

  assert.equal(
    await api.ensureConfiguredProductionRuntime(
      f.env,
      undefined,
      infrastructure,
    ),
    runtime,
  );
  await assert.rejects(
    api.ensureConfiguredProductionRuntime(f.env, undefined, {
      ...infrastructure,
      imageRenderer: { ...imageRenderer },
    }),
  );
});

test("configured production stages and publishes an isolated synthetic original", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    origin: "https://runtime.example.invalid",
    r2Buckets,
  });
  await learningSchema(f);
  for (const sql of largeUploadSchemaPlan().statements) await f.run(sql);
  let parserCalls = 0;
  const namespace = {
    idFromName() {
      parserCalls++;
      return "synthetic";
    },
    get() {
      parserCalls++;
      throw Error("parser is not needed to start upload");
    },
  };
  // Buffer only the disposable Node-to-Miniflare bridge; Worker code streams.
  const r2 = f.r2.MATERIAL_ORIGINALS;
  const multipartEvents = [];
  const originals = {
    get: (...args) => r2.get(...args),
    head: (...args) => r2.head(...args),
    list: (...args) => r2.list(...args),
    delete: (...args) => r2.delete(...args),
    createMultipartUpload: async (...args) => {
      try {
        const result = await r2.createMultipartUpload(...args);
        multipartEvents.push("created");
        return result;
      } catch (error) {
        multipartEvents.push("failed:" + error.name);
        throw error;
      }
    },
    resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
    put: async (key, value, options) =>
      r2.put(key, await new Response(value).arrayBuffer(), options),
  };
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    MATERIAL_ORIGINALS: originals,
    MATERIAL_CLEAN: f.r2.MATERIAL_CLEAN,
    LARGE_UPLOADS_ENABLED: "true",
    LARGE_OFFICE_UPLOADS_ENABLED: "true",
    LARGE_IMAGE_UPLOADS_ENABLED: "true",
    LARGE_PDF_CONTAINER: namespace,
    LARGE_OFFICE_CONTAINER: namespace,
    LARGE_IMAGE_CONTAINER: namespace,
  });
  const runtime = await api.ensureConfiguredProductionRuntime(f.env);
  assert.ok(runtime);
  const file = Uint8Array.of(1, 2, 3);
  const fileHash = [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", file)),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  let pdfOperation;
  for (const extension of ["pdf"]) {
    const operationId = crypto.randomUUID();
    if (extension === "pdf") pdfOperation = operationId;
    const request = await f.request(ALICE, "/intake/large-start", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId,
        filename: `synthetic.${extension}`,
        byteLength: 3,
        originalSha256: fileHash,
        courseId: COURSE.courseId,
        generateExercises: false,
        reviewBeforeArchive: true,
      },
    });
    request.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
    const response = await runtime.request(request);
    assert.equal(
      response.status,
      200,
      `${extension}: ${await response.clone().text()}`,
    );
    assert.equal((await response.json()).state, "uploading");
  }
  assert.equal(parserCalls, 0);
  const part = await f.request(ALICE, "/intake/large-part", {
    method: "POST",
    form: file,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Upload-Operation": pdfOperation,
      "X-Upload-Part-Number": "1",
      "X-Upload-Part-Sha256": fileHash,
    },
  });
  part.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
  let response = await runtime.request(part);
  assert.equal(response.status, 200, await response.clone().text());
  for (const route of ["large-finish", "large-publish"]) {
    const request = await f.request(ALICE, `/intake/${route}`, {
      method: "POST",
      input: { contractVersion: "unnc-stage2-v1", operationId: pdfOperation },
    });
    request.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
    const old = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      response = await runtime.request(request);
    } finally {
      globalThis.FixedLengthStream = old;
    }
    assert.equal(
      response.status,
      200,
      `${route}: ${await response.clone().text()}`,
    );
  }
  assert.equal((await response.json()).state, "staged");
  assert.equal(
    (await r2.list({ prefix: `original/large/${ALICE}/` })).objects.length,
    1,
  );
  const pptxOperation = crypto.randomUUID();
  const pptx = await f.request(ALICE, "/intake/large-start", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: pptxOperation,
      filename: "synthetic.pptx",
      byteLength: 3,
      originalSha256: fileHash,
      courseId: COURSE.courseId,
      generateExercises: false,
      reviewBeforeArchive: true,
    },
  });
  pptx.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(ALICE));
  const started = await runtime.request(pptx);
  if (started.status !== 200) {
    const state = await f.DB.prepare(
      "SELECT state FROM material_large_upload_operations WHERE operation_id=?",
    )
      .bind(pptxOperation)
      .first();
    assert.fail(
      `PPTX start ${started.status}, recorded state=${state?.state ?? "absent"}, multipart=${JSON.stringify(multipartEvents)}`,
    );
  }
  assert.equal((await started.json()).state, "uploading");
  assert.equal(parserCalls, 0);
});

test("configured OpenAI runtime does not require source-bound records or read secrets at startup", async (t) => {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    r2Buckets,
  });
  await learningSchema(f);
  let keyReads = 0,
    reviewReads = 0;
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    ACCOUNTS_ENABLED: "true",
    MATERIAL_ORIGINALS: observeBucket(f.r2.MATERIAL_ORIGINALS, (name) => {
      if (name === "get") reviewReads++;
    }),
    MATERIAL_CLEAN: f.r2.MATERIAL_CLEAN,
    MODEL_PROVIDER: "openai",
    OPENAI_REVIEW_SOURCE_REVISION: "a".repeat(40),
  });
  Object.defineProperty(f.env, "OPENAI_API_KEY", {
    get() {
      keyReads++;
      throw Error("MUST_NOT_READ");
    },
  });
  const runtime = await api.ensureConfiguredProductionRuntime(
    f.env,
    "b".repeat(40),
  );
  assert.ok(runtime);
  assert.equal(keyReads, 0);
  assert.equal(reviewReads, 0);
  assert.equal(
    await api.ensureConfiguredProductionRuntime(f.env, "c".repeat(40)),
    runtime,
  );
  f.env.MODEL_PROVIDER = "deepseek";
  await assert.rejects(() => api.ensureConfiguredProductionRuntime(f.env));
});

test("the actual provider boundary rechecks send permission inside its queued dispatch", async (t) => {
  const api = await apiFor(t);
  let sends = 0;
  const transport = api.createProductionDeepSeekTransport(
    { GRADER_API_KEY: "SYNTHETIC_ONLY" },
    {
      fetch: async () => {
        sends++;
        throw Error("must not send");
      },
    },
  );
  const body = JSON.stringify({
    model: "deepseek-flash",
    messages: [
      { role: "system", content: "Synthetic test instructions" },
      {
        role: "user",
        content: JSON.stringify({
          source: "Synthetic test source",
          originalSha256: "a".repeat(64),
          upstreamOcrCaptureSha256: null,
        }),
      },
    ],
    thinking: { type: "enabled" },
    reasoning_effort: "low",
    response_format: { type: "json_object" },
    max_tokens: 64,
    stream: false,
  });
  let checks = 0;
  await assert.rejects(
    transport(body, new AbortController().signal, () => {
      checks++;
      throw Error("Beijing send period changed");
    }),
  );
  assert.equal(checks, 1);
  assert.equal(sends, 0);
});

test("configured production wiring parses a private original, recognizes real question fields once, grades with exact excerpts and isolates the second account", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: fixedNow });
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    origin: "https://runtime.example.invalid",
    r2Buckets,
  });
  await learningSchema(f);
  // Remove the fixture's shared synthetic course to start both accounts empty.
  await f.run("DELETE FROM course_catalog");
  await f.run(
    "INSERT INTO platform_owner(singleton,user_id,revision) VALUES(1,?,'synthetic-owner')",
    ALICE,
  );
  const monetaryPolicy = { ...api.RUNTIME_PLATFORM_BUDGET_POLICY };
  delete monetaryPolicy.intakeIds;
  delete monetaryPolicy.resourceScopes;
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    "stage2-budget:platform-ai-budget",
    JSON.stringify({
      schemaVersion: "platform-ai-budget-v2",
      policyHash: await api.requestHash(monetaryPolicy),
      revision: 0,
      reservations: [],
    }),
  );
  const sends = [];
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    const body = JSON.parse(init.body);
    const input = JSON.parse(JSON.parse(body.messages[1].content).source);
    const recognition = input.domain === "unnc-intake-model-v1";
    assert.deepEqual(body.thinking, {
      type: recognition ? "disabled" : "enabled",
    });
    assert.equal(body.reasoning_effort, recognition ? undefined : "low");
    assert.equal(
      body.max_tokens,
      !recognition && input.answers.length === 1 ? 6144 : 8192,
    );
    sends.push(input);
    const output =
      input.domain === "unnc-intake-model-v1"
        ? {
            schemaVersion: "unnc-stage2-v1",
            classification: {
              courseId: input.courses[0].courseId,
              academicYear: input.courses[0].academicYear,
              term: input.courses[0].term,
              officialWeek: null,
              materialType: "lecture",
              title: "Synthetic private source",
              confidence: "high",
              evidence: [{ page: 1, excerpt: input.extractedPages[0].text }],
            },
            tasks: [],
            warnings: [],
            recallQuestions: [
              "opportunity cost",
              "scarcity",
              "alternative uses",
              "benefits",
              "allocation",
            ].map((concept) => ({
              prompt: `Explain ${concept} using the source.`,
              sources: [{ page: 1, excerpt: input.extractedPages[0].text }],
            })),
          }
        : {
            schemaVersion: "unnc-private-grade-v1",
            items: input.answers.map((answer) => ({
              answerId: answer.answerId,
              questionId: answer.questionId,
              verdict: "correct",
              errorKind: "none",
              feedback: "Synthetic controlled HTTP grade",
              nextPrompt: "Apply this concept to another choice.",
              sources: input.source.questions.find(
                (q) => q.questionId === answer.questionId,
              ).sources,
            })),
          };
    return Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: JSON.stringify(output) },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  Object.assign(f.env, {
    ACCOUNT_PREVIEW: undefined,
    ACCOUNT_PREVIEW_HTTP_ORIGIN: undefined,
    STAGE2_ACCESS_ENABLED: "true",
    ...Object.fromEntries(
      r2Buckets.map((name) => [
        name,
        observeBucket(f.r2[name], (method, args) => {
          if (method === "get")
            assert.doesNotMatch(args[0], /^release-reviews\//);
        }),
      ]),
    ),
    GRADER_API_KEY: "SYNTHETIC_ONLY",
  });
  const runtime = await api.ensureConfiguredProductionRuntime(f.env);
  const call = async (actor, route, options, expectedStatus = 200) => {
    const request = await f.request(actor, route, options);
    request.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(actor));
    const response = await runtime.request(request);
    const json = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(json));
    return json;
  };
  const prose =
    "Opportunity cost is the value of the next best alternative forgone when a choice is made. Scarcity requires choices because resources have alternative uses. Comparing benefits with opportunity costs explains the allocation of scarce resources.";
  assert.equal((await call(ALICE, "/me")).role, "platform_owner");
  assert.equal((await call(BOB, "/me")).role, "user");
  await call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: COURSE.name,
      code: COURSE.code,
      academicYear: COURSE.academicYear,
      term: COURSE.term,
    },
  });
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "synthetic-private.pdf");
  form.set("file", new Blob([textPdf(prose)]), "synthetic-private.pdf");
  const uploaded = await call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  await runtime.process({
    kind: "parse",
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: uploaded.attempt,
  });
  await runtime.reconcile(false);
  const staged = await call(
    ALICE,
    "/intake/status?intakeId=" + uploaded.intakeId,
  );
  assert.equal(staged.state, "staged");
  assert.equal(sends.length, 0, "Background and GET must not dispatch AI");
  const parsed = await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: staged.intakeId,
      expectedRevision: staged.revision,
    },
  });
  assert.equal(parsed.modelJob.state, "queued", JSON.stringify(parsed));
  assert.equal(sends.length, 0, "Foreground parse must not dispatch the model");
  await call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: parsed.modelJob.operationId,
      intakeId: parsed.intakeId,
      expectedRevision: parsed.revision,
    },
  });
  const status = await call(
    ALICE,
    "/intake/status?intakeId=" + uploaded.intakeId,
  );
  assert.ok(status.draft, JSON.stringify(status));
  assert.equal(status.draft.value.recallQuestions.length, 5);
  assert.equal(sends.length, 1);
  const confirmed = await call(ALICE, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(status),
  });
  const initial = await call(
    ALICE,
    "/materials/initial-questions?materialVersionId=" +
      confirmed.materialVersionId,
  );
  assert.equal(initial.provenance, "private_original");
  assert.equal(initial.questions.length, 5);
  const extractedSource = sends[0].extractedPages[0].text;
  assert.ok(extractedSource.length > 60);
  assert.ok(prose.includes(extractedSource));
  assert.equal(initial.questions[0].sourceText[0].text, extractedSource);
  assert.deepEqual(await bucketSnapshot(f.r2.MATERIAL_CLEAN), []);
  const storedOriginals = await bucketSnapshot(f.r2.MATERIAL_ORIGINALS);
  assert.ok(storedOriginals.length > 0);
  assert.ok(
    storedOriginals.some(([, bytes]) =>
      Buffer.from(bytes).equals(Buffer.from(textPdf(prose))),
    ),
  );
  const source = {
    materialVersionId: confirmed.materialVersionId,
    setId: initial.setId,
    setRevision: initial.revision,
    questionIds: initial.questions.map((q) => q.questionId),
  };
  const opened = await call(ALICE, "/learning/open", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      source,
    },
  });
  let saved = await call(ALICE, "/learning/answer", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      sessionId: opened.receipt.sessionId,
      expectedRevision: opened.receipt.revision,
      questionId: source.questionIds[0],
      answer: "The next best alternative forgone.",
    },
  });
  // This end-to-end case exercises one complete round. Per-question
  // submission and untouched questions are covered by learning-partial-feedback.
  for (const questionId of source.questionIds.slice(1)) {
    saved = await call(ALICE, "/learning/answer", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        sessionId: opened.receipt.sessionId,
        expectedRevision: saved.receipt.revision,
        questionId,
        answer:
          "Scarce resources have alternative uses; compare the benefits with the opportunity cost of the choice.",
      },
    });
  }
  const gradeInput = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    sessionId: opened.receipt.sessionId,
    expectedRevision: saved.receipt.revision,
  };
  await call(ALICE, "/learning/grade", { method: "POST", input: gradeInput });
  await call(ALICE, "/learning/grade", { method: "POST", input: gradeInput });
  const aliceRefreshed = await call(
    ALICE,
    "/learning/session?sessionId=" + opened.receipt.sessionId,
  );
  assert.equal(aliceRefreshed.session.job.state, "complete");
  assert.equal(
    aliceRefreshed.session.answers.length,
    source.questionIds.length,
  );
  assert.ok(
    aliceRefreshed.session.answers.every(
      (answer) => answer.grade?.verdict === "correct",
    ),
  );
  assert.deepEqual(
    (await call(ALICE, "/learning/history")).history.map(
      (entry) => entry.sessionId,
    ),
    [opened.receipt.sessionId],
  );
  assert.equal(
    sends.length,
    2,
    "One completed round and its replay dispatch grading once",
  );
  assert.deepEqual(
    sends[1].answers.map((answer) => answer.questionId),
    source.questionIds,
  );
  assert.ok(
    sends[1].source.questions.every(
      (question) => question.sourceText[0].text === extractedSource,
    ),
  );
  const rows = (
    await f.DB.prepare(
      "SELECT purpose,questions,state,json_extract(budget_binding,'$.request.maxOutputTokens') AS maxOutputTokens FROM ai_daily_usage WHERE state!='imported' ORDER BY purpose",
    ).all()
  ).results;
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      {
        purpose: "practice",
        questions: source.questionIds.length,
        state: "settled",
        maxOutputTokens: 8192,
      },
      {
        purpose: "upload",
        questions: 0,
        state: "settled",
        maxOutputTokens: 8192,
      },
    ],
  );
  const deniedRequest = await f.request(
    BOB,
    "/materials/initial-questions?materialVersionId=" +
      confirmed.materialVersionId,
  );
  deniedRequest.headers.set("Cookie", "__Host-workbench=" + f.tokens.get(BOB));
  const denied = await runtime.request(deniedRequest);
  assert.equal(denied.status, 403);
  // An empty second account can recognize its own upload without a course code.
  await call(BOB, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "Bob private course",
      academicYear: COURSE.academicYear,
      term: COURSE.term,
    },
  });
  assert.equal((await call(ALICE, "/courses")).courses.length, 1);
  assert.equal((await call(BOB, "/courses")).courses.length, 1);
  form.set("operationId", crypto.randomUUID());
  const bobUpload = await call(BOB, "/intake/upload", { method: "POST", form });
  await runtime.process({
    kind: "parse",
    intakeId: bobUpload.intakeId,
    revision: bobUpload.revision,
    attempt: bobUpload.attempt,
  });
  await runtime.reconcile(false);
  const bobStaged = await call(
    BOB,
    "/intake/status?intakeId=" + bobUpload.intakeId,
  );
  assert.equal(bobStaged.state, "staged");
  assert.equal(sends.length, 2, "Background and GET must not dispatch AI");
  const bobParsed = await call(BOB, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: bobStaged.intakeId,
      expectedRevision: bobStaged.revision,
    },
  });
  assert.equal(bobParsed.modelJob.state, "queued", JSON.stringify(bobParsed));
  assert.equal(sends.length, 2, "Foreground parse must not dispatch the model");
  await call(BOB, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: bobParsed.modelJob.operationId,
      intakeId: bobParsed.intakeId,
      expectedRevision: bobParsed.revision,
    },
  });
  const bobStatus = await call(
    BOB,
    "/intake/status?intakeId=" + bobUpload.intakeId,
  );
  assert.ok(bobStatus.draft, JSON.stringify(bobStatus));
  const beijingDay = new Date(fixedNow + 8 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const capAttempt = crypto.randomUUID();
  const objectsBeforeLimit = await bucketSnapshot(f.r2.MATERIAL_ORIGINALS);
  await f.run(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,'legacy:admin','upload',?,0,10000000,10000000,'settled')",
    capAttempt,
    beijingDay,
    "b".repeat(64),
  );
  const retryInput = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: bobStatus.intakeId,
    expectedRevision: bobStatus.revision,
  };
  // Monetary ceilings are disabled. Previously recorded costs do not block
  // this explicit retry, and replay must not send it a second time.
  const retried = await call(BOB, "/intake/draft", {
    method: "POST",
    input: retryInput,
  });
  assert.equal(retried.failure, null);
  assert.equal(retried.modelJob.state, "complete");
  assert.equal(sends.length, 4);
  assert.deepEqual(
    await bucketSnapshot(f.r2.MATERIAL_ORIGINALS),
    objectsBeforeLimit,
  );
  assert.deepEqual(
    await call(BOB, "/intake/draft", { method: "POST", input: retryInput }),
    retried,
  );
  assert.equal(sends.length, 4, "replay never sends recognition twice");
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM ai_daily_usage WHERE state='prepared'",
      ).first()
    ).n,
    0,
  );
  await f.run("DELETE FROM ai_daily_usage WHERE attempt_id=?", capAttempt);
  const bobConfirmed = await call(BOB, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(retried),
  });
  const bobInitial = await call(
    BOB,
    "/materials/initial-questions?materialVersionId=" +
      bobConfirmed.materialVersionId,
  );
  assert.equal(bobInitial.provenance, "private_original");
  assert.equal(bobInitial.questions.length, 5);
  assert.notEqual(bobConfirmed.materialVersionId, confirmed.materialVersionId);
  assert.equal(sends.length, 4);
  const bobSource = {
    materialVersionId: bobConfirmed.materialVersionId,
    setId: bobInitial.setId,
    setRevision: bobInitial.revision,
    questionIds: bobInitial.questions.map((q) => q.questionId),
  };
  const bobOpened = await call(BOB, "/learning/open", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      source: bobSource,
    },
  });
  let bobSaved = await call(BOB, "/learning/answer", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      sessionId: bobOpened.receipt.sessionId,
      expectedRevision: bobOpened.receipt.revision,
      questionId: bobSource.questionIds[0],
      answer: "The alternative forgone when choosing.",
    },
  });
  for (const questionId of bobSource.questionIds.slice(1)) {
    bobSaved = await call(BOB, "/learning/answer", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        sessionId: bobOpened.receipt.sessionId,
        expectedRevision: bobSaved.receipt.revision,
        questionId,
        answer:
          "Scarcity means choosing between alternative uses of resources and their benefits.",
      },
    });
  }
  const bobGrade = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    sessionId: bobOpened.receipt.sessionId,
    expectedRevision: bobSaved.receipt.revision,
  };
  await call(BOB, "/learning/grade", { method: "POST", input: bobGrade });
  await call(BOB, "/learning/grade", { method: "POST", input: bobGrade });
  assert.equal(sends.length, 5);
  const bobRefreshed = await call(
    BOB,
    "/learning/session?sessionId=" + bobOpened.receipt.sessionId,
  );
  assert.equal(bobRefreshed.session.job.state, "complete");
  assert.equal(
    bobRefreshed.session.answers.length,
    bobSource.questionIds.length,
  );
  assert.ok(
    bobRefreshed.session.answers.every(
      (answer) => answer.grade?.verdict === "correct",
    ),
  );
  assert.deepEqual(
    sends[4].answers.map((answer) => answer.questionId),
    bobSource.questionIds,
  );
  assert.deepEqual(
    (await call(BOB, "/learning/history")).history.map(
      (entry) => entry.sessionId,
    ),
    [bobOpened.receipt.sessionId],
  );
  assert.deepEqual(
    (await call(ALICE, "/learning/history")).history.map(
      (entry) => entry.sessionId,
    ),
    [opened.receipt.sessionId],
  );

  const forgedHeaders = { "X-Role": "platform_owner", owner: ALICE };
  const forged = await call(BOB, "/me", { headers: forgedHeaders });
  assert.equal(forged.role, "user");
  assert.equal(forged.accountId, BOB);
  assert.equal(forged.dataOwner, BOB);
  for (const headers of [{}, forgedHeaders]) {
    const forbiddenRead = await call(
      BOB,
      "/learning/session?sessionId=" + opened.receipt.sessionId,
      { headers },
      404,
    );
    assert.equal(forbiddenRead.error.code, "NOT_FOUND");
    const forbiddenGrade = await call(
      BOB,
      "/learning/grade",
      {
        method: "POST",
        headers,
        input: { ...gradeInput, operationId: crypto.randomUUID() },
      },
      404,
    );
    assert.equal(forbiddenGrade.error.code, "NOT_FOUND");
  }
  assert.equal(sends.length, 5, "cross-account attempts never reach the model");
  assert.deepEqual(
    (
      await call(
        ALICE,
        "/learning/session?sessionId=" + opened.receipt.sessionId,
      )
    ).session,
    aliceRefreshed.session,
  );

  const answerOne = async (actor, source) => {
    // Quota edges intentionally use a fully answered one-question selection.
    const singleQuestionSource = {
      ...source,
      questionIds: source.questionIds.slice(0, 1),
    };
    const opened = await call(actor, "/learning/open", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        source: singleQuestionSource,
      },
    });
    const saved = await call(actor, "/learning/answer", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        sessionId: opened.receipt.sessionId,
        expectedRevision: opened.receipt.revision,
        questionId: singleQuestionSource.questionIds[0],
        answer: "The next best alternative forgone.",
      },
    });
    return {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      sessionId: opened.receipt.sessionId,
      expectedRevision: saved.receipt.revision,
    };
  };
  const priorQuestions = crypto.randomUUID();
  const alreadyGraded = source.questionIds.length;
  const earlierQuestions = 100 - alreadyGraded - 1;
  await f.run(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,? ,?,'practice',?,?,1,1,'settled')",
    priorQuestions,
    beijingDay,
    "native:" + ALICE,
    "c".repeat(64),
    earlierQuestions,
  );
  assert.equal((await call(ALICE, "/learning/history")).remaining.questions, 1);
  const hundredth = await answerOne(ALICE, source);
  await call(ALICE, "/learning/grade", { method: "POST", input: hundredth });
  assert.equal(sends.length, 6, "the account's 100th question is graded");
  const hundredAndFirst = await answerOne(ALICE, source);
  const questionLimit = await call(
    ALICE,
    "/learning/grade",
    {
      method: "POST",
      input: hundredAndFirst,
    },
    429,
  );
  assert.equal(questionLimit.error.code, "USAGE_LIMIT");
  assert.equal(sends.length, 6, "the 101st question never reaches the model");
  const limitedSession = await call(
    ALICE,
    "/learning/session?sessionId=" + hundredAndFirst.sessionId,
  );
  assert.equal(limitedSession.remaining.questions, 0);
  assert.equal(limitedSession.session.job.state, "failed");
  assert.equal(limitedSession.session.job.delivery, "not_sent");
  assert.equal(
    limitedSession.session.answers[0].text,
    "The next best alternative forgone.",
  );
  assert.equal(limitedSession.session.answers[0].grade, null);
  assert.ok((await call(BOB, "/learning/history")).remaining.questions > 0);
  await f.run("DELETE FROM ai_daily_usage WHERE attempt_id=?", priorQuestions);

  const practiceSpent = (
    await f.DB.prepare(
      "SELECT COALESCE(SUM(charged_cost_micros),0) n FROM ai_daily_usage WHERE day=? AND purpose='practice' AND state='settled'",
    )
      .bind(beijingDay)
      .first()
  ).n;
  const reserveAttempt = crypto.randomUUID();
  await f.run(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,'legacy:admin','practice',?,0,?,?, 'settled')",
    reserveAttempt,
    beijingDay,
    "d".repeat(64),
    7_000_000 - practiceSpent,
    7_000_000 - practiceSpent,
  );
  const reserveGrade = await answerOne(BOB, bobSource);
  const reserved = await call(BOB, "/learning/grade", {
    method: "POST",
    input: reserveGrade,
  });
  assert.ok(reserved.receipt);
  assert.equal(
    sends.length,
    7,
    "recorded monetary spending does not block grading",
  );
  const reserveSession = await call(
    BOB,
    "/learning/session?sessionId=" + reserveGrade.sessionId,
  );
  assert.ok(reserveSession.remaining.questions > 0);
  assert.equal(reserveSession.session.job.state, "complete");
  assert.equal(reserveSession.session.answers[0].grade.verdict, "correct");
  const reserveForm = new FormData();
  reserveForm.set("contractVersion", "unnc-stage2-v1");
  reserveForm.set("operationId", crypto.randomUUID());
  reserveForm.set("filename", "upload-reserve.pdf");
  reserveForm.set(
    "file",
    new Blob([textPdf(prose + " Upload reserve remains available.")]),
    "upload-reserve.pdf",
  );
  const reserveUpload = await call(BOB, "/intake/upload", {
    method: "POST",
    form: reserveForm,
  });
  await runtime.process({
    kind: "parse",
    intakeId: reserveUpload.intakeId,
    revision: reserveUpload.revision,
    attempt: reserveUpload.attempt,
  });
  await runtime.reconcile(false);
  const reserveStaged = await call(
    BOB,
    "/intake/status?intakeId=" + reserveUpload.intakeId,
  );
  assert.equal(reserveStaged.state, "staged");
  assert.equal(sends.length, 7, "Background and GET must not dispatch AI");
  const reserveParsed = await call(BOB, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: reserveStaged.intakeId,
      expectedRevision: reserveStaged.revision,
    },
  });
  assert.equal(
    reserveParsed.modelJob.state,
    "queued",
    JSON.stringify(reserveParsed),
  );
  assert.equal(sends.length, 7, "Foreground parse must not dispatch the model");
  await call(BOB, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: reserveParsed.modelJob.operationId,
      intakeId: reserveParsed.intakeId,
      expectedRevision: reserveParsed.revision,
    },
  });
  const reserveStatus = await call(
    BOB,
    "/intake/status?intakeId=" + reserveUpload.intakeId,
  );
  assert.equal(reserveStatus.modelJob.state, "complete");
  assert.equal(reserveStatus.draft.value.recallQuestions.length, 5);
  assert.equal(
    sends.length,
    8,
    "upload recognition proceeds with monetary ceilings disabled",
  );
  assert.ok(
    (await bucketSnapshot(f.r2.MATERIAL_ORIGINALS)).length >
      objectsBeforeLimit.length,
  );
  assert.deepEqual(await bucketSnapshot(f.r2.MATERIAL_CLEAN), []);
});
