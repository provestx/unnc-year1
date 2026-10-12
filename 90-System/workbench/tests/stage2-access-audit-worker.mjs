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
await build({
  stdin: {
    contents: `import {createIdentityPort} from './cloud/access/identity.ts';
      import {createAdminAuditPort,handleAdminBodyRequest} from './cloud/access/audit.ts';
      import {createMappedLegacyBodyReader} from './cloud/access/body-readers.ts';
      const mapping=${JSON.stringify(taskMapping)};
      export default {async fetch(request,env){
        let bodyQueries=0;
        const mode=request.headers.get('X-Synthetic-Mode');
        const revoke=()=>env.DB.prepare("UPDATE account_capability_grants SET revoked_at=? WHERE user_id=? AND capability='business:body:read'").bind('${bodyAt}','${actorId}').run();
        const DB={prepare(query){
          if(/SELECT.*(?:payload|\\*)/i.test(query)&&/account_task_content|cloud_sessions/.test(query)) bodyQueries++;
          let statement=env.DB.prepare(query),values=[];
          const api={bind(...input){values=input;statement=statement.bind(...input);return api;},
            async first(...input){const value=await statement.first(...input);if(mode==='revoke_after_read'&&query.includes('SELECT read_at,edited_at,payload'))await revoke();return value;},
            all:(...input)=>statement.all(...input),
            async run(){const result=await statement.run();if(query.startsWith('INSERT INTO account_admin_audit')&&values[3]==='approved'){
              if(mode==='revoke_after_approve')await revoke();
              if(mode==='metadata_after_approve')await env.DB.prepare("UPDATE account_task_content SET edited_at='2026-10-12T01:00:00.000Z' WHERE owner_id=?").bind('${otherId}').run();
            }return result;}};
          return api;
        }};
        const identity=createIdentityPort({DB,ACCOUNTS_ENABLED:'true',STAGE2_ACCESS_ENABLED:'true'});
        const audit=createAdminAuditPort({db:DB,identity});
        const legacy=createMappedLegacyBodyReader(DB,{async lookup(kind,id){return kind===mapping.kind&&id===mapping.resourceId?{...mapping}:null;}});
        const reader=mode?.startsWith('clean_')?{
          async describe(kind,id,page){return kind==='material_clean_page'&&id===mapping.resourceId&&page===1?{kind,resourceId:id,page,ownerId:mapping.ownerId,revision:'clean-1'}:null;},
          async read(){const jpeg=mode==='clean_jpeg',bad=mode==='clean_bad';return new Response(Uint8Array.from(jpeg?[255,216,255,224]:bad?[60,115,118,103]:[137,80,78,71,13,10,26,10]),{headers:{'Content-Type':jpeg?'image/jpeg':'image/png','X-Storage-Key':'SECRET_PRIVATE_KEY'}});}
        }:legacy;
        const response=await handleAdminBodyRequest(request,identity,audit,reader);
        const headers=new Headers(response.headers);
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
    auditTestSchema;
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
