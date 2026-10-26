// Real local workerd/D1 + actual identity/audit adapters. Synthetic accounts only.
import { test, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Miniflare, NoOpLog } from "miniflare";
import { tokenHash } from "../cloud/account-crypto.mjs";
import {
  auditTestSchema,
  actorId,
  otherId,
  resourceId,
  bodyAt,
  bodyMarker,
  token,
  origin,
  taskPayload,
  taskMapping,
} from "./stage2-access-audit-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-stage2-audit-worker-"),
);
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const bundle = path.join(temp, "worker.mjs");
const nativeRevision = "55555555-5555-4555-8555-555555555555";
const changedRevision = "66666666-6666-4666-8666-666666666666";
const nativeAnswerId = "77777777-7777-4777-8777-777777777777";
const nativeFeedback = "SYNTHETIC_PRIVATE_GRADE_NO_LOG";
const nativeSource = [{ page: 1, excerptHash: "1".repeat(64) }];
const nativeSession = {
  ownerId: otherId,
  sessionId: resourceId,
  revision: nativeRevision,
  source: {
    selection: {
      materialVersionId: resourceId,
      setId: changedRevision,
      setRevision: "synthetic-set-1",
      questionIds: ["SYN-Q1"],
    },
    fingerprint: "2".repeat(64),
    questions: [
      {
        questionId: "SYN-Q1",
        prompt: "Synthetic prompt",
        sources: nativeSource,
      },
    ],
  },
  answers: [
    {
      answerId: nativeAnswerId,
      questionId: "SYN-Q1",
      text: bodyMarker,
      savedAt: bodyAt,
      grade: {
        answerId: nativeAnswerId,
        questionId: "SYN-Q1",
        verdict: "correct",
        errorKind: "none",
        feedback: nativeFeedback,
        nextPrompt: "Synthetic follow-up",
        sources: nativeSource,
      },
    },
  ],
  job: null,
  state: "active",
  createdAt: bodyAt,
  updatedAt: bodyAt,
  archivedAt: null,
  retentionUntil: null,
};
const nativeLegacyMapping = {
  ...taskMapping,
  kind: "practice_body",
  source: "cloud_sessions",
  storageOwner: "admin",
  legacyId: changedRevision,
};
await build({
  stdin: {
    contents: `import {createIdentityPort} from './cloud/access/identity.ts';
      import {createAdminAuditPort,handleAdminBodyRequest} from './cloud/access/audit.ts';
      import {createMappedLegacyBodyReader} from './cloud/access/body-readers.ts';
      import {createNativeLearningBodyReader} from './cloud/access/native-learning-body-reader.ts';
      import {createStage2AccessAssembly} from './cloud/stage2-access-assembly.ts';
      const mapping=${JSON.stringify(taskMapping)};
      const nativeLegacyMapping=${JSON.stringify(nativeLegacyMapping)};
      export default {async fetch(request,env){
        let bodyQueries=0;
        const mode=request.headers.get('X-Synthetic-Mode');
        const revoke=()=>env.DB.prepare("UPDATE account_capability_grants SET revoked_at=? WHERE user_id=? AND capability='business:body:read'").bind('${bodyAt}','${actorId}').run();
        const changeNative=()=>mode.endsWith('missing')
          ?env.DB.prepare("DELETE FROM private_learning_sessions WHERE session_id=?").bind('${resourceId}').run()
          :mode.includes('owner')
            ?env.DB.prepare("UPDATE private_learning_sessions SET owner_id=?,payload=json_set(payload,'$.ownerId',?) WHERE session_id=?").bind('${actorId}','${actorId}','${resourceId}').run()
            :env.DB.prepare("UPDATE private_learning_sessions SET revision=?,payload=json_set(payload,'$.revision',?) WHERE session_id=?").bind('${changedRevision}','${changedRevision}','${resourceId}').run();
        const DB={prepare(query){
          // Count full payload projections; json_extract(payload, '$.erased') is metadata only.
          if(query.includes('payload FROM private_learning_sessions') || query.includes('SELECT * FROM private_learning_sessions') || (!/private_learning_sessions/.test(query) && /SELECT.*(?:payload|\\*)/i.test(query)&&/account_task_content|cloud_sessions/.test(query))) bodyQueries++;
          let statement=env.DB.prepare(query),values=[];
          const api={bind(...input){values=input;statement=statement.bind(...input);return api;},
            async first(...input){const value=await statement.first(...input);if(mode==='revoke_after_read'&&query.includes('SELECT read_at,edited_at,payload'))await revoke();if(mode?.startsWith('native_after_read_')&&query.includes('payload FROM private_learning_sessions'))await changeNative();return value;},
            all:(...input)=>statement.all(...input),
            async run(){const result=await statement.run();if(query.startsWith('INSERT INTO account_admin_audit')&&values[3]==='approved'){
              if(mode==='revoke_after_approve')await revoke();
              if(mode==='metadata_after_approve')await env.DB.prepare("UPDATE account_task_content SET edited_at='2026-10-12T01:00:00.000Z' WHERE owner_id=?").bind('${otherId}').run();
              if(mode?.startsWith('native_after_approve_'))await changeNative();
            }return result;}};
          return api;
        }};
        const identity=createIdentityPort({DB,ACCOUNTS_ENABLED:'true',STAGE2_ACCESS_ENABLED:'true'});
        const audit=createAdminAuditPort({db:DB,identity});
        const legacyMaps={async lookup(kind,id){return kind===mapping.kind&&id===mapping.resourceId?{...mapping}:['native_legacy','native_ambiguous'].includes(mode)&&kind===nativeLegacyMapping.kind&&id===nativeLegacyMapping.resourceId?{...nativeLegacyMapping}:null;}};
        const legacy=createMappedLegacyBodyReader(DB,legacyMaps);
        const selected=mode?.startsWith('clean_')?{
          async describe(kind,id,page){return kind==='material_clean_page'&&id===mapping.resourceId&&page===1?{kind,resourceId:id,page,ownerId:mapping.ownerId,revision:'clean-1'}:null;},
          async read(){const jpeg=mode==='clean_jpeg',bad=mode==='clean_bad';return new Response(Uint8Array.from(jpeg?[255,216,255,224]:bad?[60,115,118,103]:[137,80,78,71,13,10,26,10]),{headers:{'Content-Type':jpeg?'image/jpeg':'image/png','X-Storage-Key':'SECRET_PRIVATE_KEY'}});}
        }:mode?.startsWith('native_')?createNativeLearningBodyReader(DB,legacy):legacy;
        let target;
        const reader={async describe(...input){target=await selected.describe(...input);return target;},read:(...input)=>selected.read(...input)};
        // Server-injected marker only enables the assembly's native reader registration.
        // No learning service/model method is invoked by this admin/body request.
        const response=mode==='native_assembly'
          ?await createStage2AccessAssembly({DB,ACCOUNTS_ENABLED:'true',STAGE2_ACCESS_ENABLED:'true'},{learning:{} as never,legacyBodyMaps:legacyMaps}).request(request)
          :await handleAdminBodyRequest(request,identity,audit,reader);
        const headers=new Headers(response.headers);
        if(mode==='native_once'&&target){
          for(const [name,value] of [['Forged',{...target}],['Reused',target]]){
            try{await selected.read(value);headers.set('X-Synthetic-'+name,'RETURNED_BODY');}
            catch(error){headers.set('X-Synthetic-'+name,error.code??'UNAVAILABLE');}
          }
        }
        headers.set('X-Synthetic-Body-Queries',String(bodyQueries));
        headers.set('X-Synthetic-Request-Body-Used',String(request.bodyUsed));
        return new Response(response.body,{status:response.status,headers});
      }};`,
    resolveDir: app,
    loader: "ts",
    sourcefile: "synthetic-audited-body-worker.ts",
  },
  outfile: bundle,
  bundle: true,
  platform: "neutral",
  format: "esm",
  mainFields: ["module", "main"],
  external: ["node:*"],
  logLevel: "silent",
});
let runtime, DB, outbound;
beforeEach(async () => {
  outbound = 0;
  runtime = new Miniflare({
    scriptPath: bundle,
    modules: true,
    modulesRoot: temp,
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "synthetic-stage2-audited-body" },
    d1Persist: false,
    outboundService: () => {
      outbound++;
      throw new Error("No external calls in synthetic tests");
    },
  });
  DB = await runtime.getD1Database("DB");
  const schema =
    fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8") +
    [
      "0002-isolated-account-preview.sql",
      "0003-owner-task-content.sql",
      "0004-student-email.sql",
    ]
      .map((name) =>
        fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"),
      )
      .join("\n") +
    auditTestSchema +
    fs
      .readFileSync(
        path.join(app, "cloud/migrations/0009-private-learning.sql"),
        "utf8",
      )
      .match(/CREATE TABLE private_learning_sessions \([\s\S]*?\n\);/)[0];
  const results = await DB.batch(
    schema
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .map((query) => query.trim())
      .filter(Boolean)
      .map((query) => DB.prepare(query)),
  );
  assert.ok(results.every((result) => result.success));
  const now = Date.now();
  await DB.batch([
    DB.prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,'reader_a','synthetic','user',?)",
    ).bind(actorId, now),
    DB.prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,'student_b','synthetic','user',?)",
    ).bind(otherId, now),
    DB.prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)").bind(
      await tokenHash(token),
      actorId,
      now,
      now,
      now + 600000,
    ),
    DB.prepare("INSERT INTO account_grant_state VALUES(?,'grant-1')").bind(
      actorId,
    ),
    DB.prepare(
      "INSERT INTO account_capability_grants VALUES(?,'business:manage','grant-1',NULL)",
    ).bind(actorId),
    DB.prepare(
      "INSERT INTO account_capability_grants VALUES(?,'business:body:read','grant-1',NULL)",
    ).bind(actorId),
    DB.prepare("INSERT INTO account_task_content VALUES(?,?,?,?,?)").bind(
      otherId,
      taskMapping.legacyId,
      bodyAt,
      bodyAt,
      taskPayload,
    ),
    DB.prepare(
      "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
    ).bind(
      otherId,
      resourceId,
      nativeRevision,
      nativeSession.state,
      bodyAt,
      bodyAt,
      JSON.stringify(nativeSession),
    ),
  ]);
});
afterEach(async () => {
  assert.equal(outbound, 0);
  await runtime?.dispose();
  runtime = null;
});
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const input = {
  contractVersion: "unnc-stage2-v1",
  kind: "task_body",
  resourceId,
  page: null,
  purpose: "support",
};
async function call({
  headers = {},
  mode = null,
  body = input,
  path = "/api/local/v2/admin/body",
} = {}) {
  return runtime.dispatchFetch(origin + path, {
    method: "POST",
    headers: {
      Cookie: "__Host-workbench=" + token,
      Origin: origin,
      "X-Workbench-CSRF": await tokenHash("csrf:" + token),
      "Content-Type": "application/json",
      ...(mode ? { "X-Synthetic-Mode": mode } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const rows = async () =>
  (await DB.prepare("SELECT * FROM account_admin_audit ORDER BY rowid").all())
    .results;
async function denied(response, status, bodyQueries = 0) {
  assert.equal(response.status, status);
  assert.equal(
    response.headers.get("X-Synthetic-Body-Queries"),
    String(bodyQueries),
  );
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Vary"), "Cookie");
  const text = await response.text();
  assert.equal(text.includes(bodyMarker), false);
  assert.equal(text.includes(nativeFeedback), false);
  assert.equal(text.includes(token), false);
  assert.deepEqual(Object.keys(JSON.parse(text).error).sort(), [
    "code",
    "requestId",
    "retryable",
  ]);
}

test("workerd+D1 persists approved and succeeded metadata before returning only mapped private task body", async () => {
  const response = await call();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Synthetic-Body-Queries"), "1");
  assert.equal((await response.json()).body.markdown, bodyMarker);
  const events = await rows();
  assert.deepEqual(
    events.map((row) => row.phase),
    ["approved", "succeeded"],
  );
  assert.equal(events[0].target_owner, otherId);
  assert.equal(events[0].actor_id, actorId);
  assert.equal(JSON.stringify(events).includes(bodyMarker), false);
  assert.equal(JSON.stringify(events).includes(taskMapping.legacyId), false);
});

test("workerd pre-body authentication, Origin/CSRF, wrong path and capability refusals consume zero request/body data", async () => {
  for (const [options, status] of [
    [{ headers: { Cookie: "" } }, 401],
    [{ headers: { "X-Workbench-CSRF": "" } }, 403],
    [{ headers: { Origin: "https://untrusted.invalid" } }, 403],
    [{ path: "/api/local/v2/admin/body/" }, 404],
    [{ headers: { "Content-Length": "99999" }, body: "x".repeat(99999) }, 413],
  ]) {
    const response = await call(options);
    assert.equal(
      response.headers.get("X-Synthetic-Request-Body-Used"),
      "false",
    );
    await denied(response, status);
  }
  await DB.prepare(
    "UPDATE account_capability_grants SET revoked_at=? WHERE user_id=? AND capability='business:body:read'",
  )
    .bind(bodyAt, actorId)
    .run();
  const response = await call();
  assert.equal(response.headers.get("X-Synthetic-Request-Body-Used"), "false");
  await denied(response, 403);
  assert.ok((await rows()).every((row) => row.phase === "denied"));
});

test("workerd+D1 ignored/aborted/corrupted approved audit fails closed without body query", async () => {
  for (const [name, sql] of [
    [
      "ignore",
      "CREATE TRIGGER fail_approval BEFORE INSERT ON account_admin_audit WHEN NEW.phase='approved' BEGIN SELECT RAISE(IGNORE); END",
    ],
    [
      "abort",
      "CREATE TRIGGER fail_approval BEFORE INSERT ON account_admin_audit WHEN NEW.phase='approved' BEGIN SELECT RAISE(ABORT,'synthetic'); END",
    ],
    [
      "corrupt",
      "CREATE TRIGGER fail_approval AFTER INSERT ON account_admin_audit WHEN NEW.phase='approved' BEGIN UPDATE account_admin_audit SET target_revision='corrupted' WHERE event_id=NEW.event_id; END",
    ],
  ]) {
    await DB.prepare(sql).run();
    await denied(await call(), 503);
    await DB.prepare("DROP TRIGGER fail_approval").run();
    assert.ok(
      (await rows()).some(
        (row) => row.phase === "denied" && row.reason === "UNAVAILABLE",
      ),
      name,
    );
  }
  await DB.prepare("DROP TABLE account_admin_audit").run();
  await denied(await call(), 503);
});

test("workerd revocation after approval prevents body read; revocation after read discards body", async () => {
  await denied(await call({ mode: "revoke_after_approve" }), 403);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["approved", "failed"],
  );
  await DB.prepare(
    "UPDATE account_capability_grants SET revoked_at=NULL WHERE user_id=?",
  )
    .bind(actorId)
    .run();
  await denied(await call({ mode: "revoke_after_read" }), 403, 1);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["approved", "failed", "approved", "failed"],
  );
});

test("workerd approved target metadata change rejects before payload query", async () => {
  await denied(await call({ mode: "metadata_after_approve" }), 409);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["approved", "failed"],
  );
  assert.equal((await rows()).at(-1).reason, "REVISION_CONFLICT");
});

test("workerd completion audit failure returns safe 503 and persists failed result", async () => {
  await DB.prepare(
    "CREATE TRIGGER fail_completion BEFORE INSERT ON account_admin_audit WHEN NEW.phase='succeeded' BEGIN SELECT RAISE(IGNORE); END",
  ).run();
  await denied(await call(), 503, 1);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["approved", "failed"],
  );
});

test("workerd clean-page PNG/JPEG magic and privacy headers are checked before returning bytes", async () => {
  for (const [mode, type, expected] of [
    ["clean_png", "image/png", [137, 80, 78, 71, 13, 10, 26, 10]],
    ["clean_jpeg", "image/jpeg", [255, 216, 255, 224]],
  ]) {
    const response = await call({
      mode,
      body: { ...input, kind: "material_clean_page", page: 1 },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), type);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.has("X-Storage-Key"), false);
    assert.deepEqual(
      [...new Uint8Array(await response.arrayBuffer())],
      expected,
    );
  }
  await denied(
    await call({
      mode: "clean_bad",
      body: { ...input, kind: "material_clean_page", page: 1 },
    }),
    503,
  );
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["approved", "succeeded", "approved", "succeeded", "approved", "failed"],
  );
  assert.equal(
    JSON.stringify(await rows()).includes("SECRET_PRIVATE_KEY"),
    false,
  );
});

const nativeInput = { ...input, kind: "practice_body" };
const callNative = (options = {}) =>
  call({ mode: "native_read", body: nativeInput, ...options });

test("native answers and grades are returned only after a fresh approved+succeeded audit on every read", async () => {
  for (let read = 0; read < 2; read++) {
    const response = await callNative();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Synthetic-Body-Queries"), "1");
    assert.deepEqual((await response.json()).body, nativeSession);
    assert.ok(response.headers.get("X-Admin-Audit-Reference"));
  }
  const events = await rows();
  assert.deepEqual(
    events.map((row) => row.phase),
    ["approved", "succeeded", "approved", "succeeded"],
  );
  assert.ok(
    events.every(
      (row) =>
        row.target_kind === "practice_body" &&
        row.target_owner === otherId &&
        row.target_revision === nativeRevision,
    ),
  );
  assert.equal(new Set(events.map((row) => row.request_id)).size, 2);
  assert.equal(JSON.stringify(events).includes(bodyMarker), false);
  assert.equal(JSON.stringify(events).includes(nativeFeedback), false);
});

test("actual access assembly registers native practice_body and audits each admin/body request", async () => {
  const auditReferences = [];
  for (let read = 0; read < 2; read++) {
    const response = await callNative({ mode: "native_assembly" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Synthetic-Body-Queries"), "1");
    assert.deepEqual((await response.json()).body, nativeSession);
    auditReferences.push(response.headers.get("X-Admin-Audit-Reference"));
  }
  const events = await rows();
  assert.deepEqual(
    events.map((row) => row.phase),
    ["approved", "succeeded", "approved", "succeeded"],
  );
  assert.deepEqual(
    auditReferences,
    events.filter((row) => row.phase === "approved").map((row) => row.event_id),
  );
  assert.equal(new Set(auditReferences).size, 2);
  assert.ok(
    events.every(
      (row) =>
        row.target_kind === "practice_body" &&
        row.target_owner === otherId &&
        row.target_revision === nativeRevision,
    ),
  );
});

test("ordinary native account cannot read another account's answers or grades", async () => {
  await DB.prepare("DELETE FROM account_capability_grants WHERE user_id=?")
    .bind(actorId)
    .run();
  await denied(await callNative(), 403);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["denied"],
  );
});

test("native approval and completion audit failures never return private answers or grades", async () => {
  await DB.prepare(
    "CREATE TRIGGER fail_native_approval BEFORE INSERT ON account_admin_audit WHEN NEW.phase='approved' BEGIN SELECT RAISE(IGNORE); END",
  ).run();
  await denied(await callNative(), 503);
  await DB.prepare("DROP TRIGGER fail_native_approval").run();
  await DB.prepare(
    "CREATE TRIGGER fail_native_completion BEFORE INSERT ON account_admin_audit WHEN NEW.phase='succeeded' BEGIN SELECT RAISE(IGNORE); END",
  ).run();
  await denied(await callNative(), 503, 1);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["denied", "approved", "failed"],
  );
});

for (const phase of ["after_approve", "after_read"]) {
  for (const change of ["revision", "owner", "missing"]) {
    test(`native ${change} change ${phase} fails closed without returning body`, async () => {
      await denied(
        await callNative({ mode: `native_${phase}_${change}` }),
        409,
        phase === "after_read" ? 1 : 0,
      );
      assert.deepEqual(
        (await rows()).map((row) => row.phase),
        ["approved", "failed"],
      );
      assert.equal((await rows()).at(-1).reason, "REVISION_CONFLICT");
    });
  }
}

test("native malformed metadata is rejected before payload; malformed session payload is rejected by existing repository", async () => {
  await DB.prepare(
    "UPDATE private_learning_sessions SET revision=?,payload=json_set(payload,'$.revision',?)",
  )
    .bind("x".repeat(36), "x".repeat(36))
    .run();
  await denied(await callNative(), 503);
  await DB.prepare(
    "UPDATE private_learning_sessions SET revision=?,payload=json_set(payload,'$.revision',?,'$.unexpected',1)",
  )
    .bind(nativeRevision, nativeRevision)
    .run();
  await denied(await callNative(), 503, 1);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["denied", "approved", "failed"],
  );
});

test("native described targets cannot be forged or reused after an audited read", async () => {
  const response = await callNative({ mode: "native_once" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Synthetic-Forged"), "FORBIDDEN");
  assert.equal(response.headers.get("X-Synthetic-Reused"), "FORBIDDEN");
  assert.equal(response.headers.get("X-Synthetic-Body-Queries"), "1");
  assert.deepEqual((await response.json()).body, nativeSession);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["approved", "succeeded"],
  );
});

test("practice reader audits legacy fallback, denies native/legacy ambiguity and missing UUIDs", async () => {
  await DB.prepare(
    "INSERT INTO cloud_sessions VALUES(?,'admin',?,?, 'graded',?)",
  )
    .bind(changedRevision, bodyAt, bodyAt, taskPayload)
    .run();
  await denied(await callNative({ mode: "native_ambiguous" }), 503);
  await DB.prepare("DELETE FROM private_learning_sessions WHERE session_id=?")
    .bind(resourceId)
    .run();
  const response = await callNative({ mode: "native_legacy" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Synthetic-Body-Queries"), "1");
  assert.equal((await response.json()).body.markdown, bodyMarker);
  await denied(await callNative(), 404);
  assert.deepEqual(
    (await rows()).map((row) => row.phase),
    ["denied", "approved", "succeeded", "denied"],
  );
});
