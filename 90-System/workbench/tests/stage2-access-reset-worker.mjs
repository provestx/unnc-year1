// Actual local workerd + D1. The entry point below is test-only; it never
// registers production routes, reads credentials or permits external requests.
import { test, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Miniflare, NoOpLog } from "miniflare";
import { hashPassword, verifyPassword } from "../cloud/account-crypto.mjs";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-stage2-reset-worker-"),
);
fs.chmodSync(temp, 0o700);
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const bundle = path.join(temp, "worker.mjs");
await build({
  stdin: {
    contents: `import {listResetAccounts,resetPassword,issueResetLink,redeemResetLink} from './cloud/password-reset.mjs';
      export default {async fetch(request,env){
        const input=await request.json();
        let DB=env.DB;
        if(input.promoteBeforeCommit){
          DB={prepare:query=>env.DB.prepare(query),async batch(statements){
            await env.DB.prepare("INSERT INTO account_capability_grants(user_id,capability,revision,revoked_at) VALUES(?,'business:manage','synthetic-race',NULL)").bind(input.accountId).run();
            return env.DB.batch(statements);
          }};
        }
        try {
          const value=input.kind==='list'?await listResetAccounts(DB):
            input.kind==='issue'?await issueResetLink(DB,input.value):
            input.kind==='direct'?await resetPassword(DB,input.value):
            input.kind==='redeem'?await redeemResetLink(DB,input.value):null;
          return Response.json(value,{headers:{'Cache-Control':'private, no-store'}});
        }catch(error){return Response.json({error:'RESET_DENIED'},{status:error.status||503});}
      }};`,
    resolveDir: app,
    sourcefile: "synthetic-stage2-reset-worker.mjs",
  },
  outfile: bundle,
  bundle: true,
  platform: "neutral",
  format: "esm",
  mainFields: ["module", "main"],
  external: ["node:*"],
  logLevel: "silent",
});

const alice = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  username: "alice_synth",
};
const bob = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  username: "bob_synth",
};
const oldPassword = "Synthetic worker stage2 reset old!";
const newPassword = "Synthetic worker stage2 reset new!";
const oldHash = await hashPassword(oldPassword);
const now = 1780000000000;
const origin = "https://stage2-reset-worker.invalid";
const passwordInput = {
  ...alice,
  password: newPassword,
  confirmPassword: newPassword,
};
const linkInput = { ...alice, origin, now };
let runtime, DB;

beforeEach(async () => {
  runtime = new Miniflare({
    modules: true,
    scriptPath: bundle,
    modulesRoot: temp,
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "synthetic-stage2-reset-only" },
    d1Persist: false,
    outboundService: () => {
      throw new Error("External requests are forbidden in synthetic tests");
    },
  });
  DB = await runtime.getD1Database("DB");
  const schema =
    [
      "0002-isolated-account-preview.sql",
      "0004-student-email.sql",
      "0005-password-reset.sql",
    ]
      .map((file) =>
        fs.readFileSync(path.join(app, "cloud/migrations", file), "utf8"),
      )
      .join("\n") +
    "\n" +
    resetAccessSchema;
  const results = await DB.batch(
    schema
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .map((query) => query.trim())
      .filter(Boolean)
      .map((query) => DB.prepare(query)),
  );
  assert.ok(results.every((result) => result.success === true));
  for (const account of [alice, bob]) {
    await DB.batch([
      DB.prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',?)",
      ).bind(account.id, account.username, oldHash, now),
      DB.prepare(
        "INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) VALUES(?,?,'user',?,?,?)",
      ).bind(
        account.id.replaceAll("-", "").repeat(2),
        account.id,
        now,
        now,
        now + 1,
      ),
      DB.prepare(
        "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
      ).bind(account.id, JSON.stringify({ privateMarker: account.username })),
    ]);
  }
});
afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
});
after(() => fs.rmSync(temp, { recursive: true, force: true }));

async function call(kind, value = {}, extra = {}) {
  const response = await runtime.dispatchFetch(origin + "/synthetic-only", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, value, ...extra }),
  });
  return { status: response.status, value: await response.json() };
}
async function issue() {
  const response = await call("issue", linkInput);
  assert.equal(response.status, 200);
  return new URLSearchParams(new URL(response.value.url).hash.slice(1)).get(
    "token",
  );
}
async function rows(query, ...bindings) {
  const result = await DB.prepare(query)
    .bind(...bindings)
    .all();
  assert.equal(result.success, true);
  return result.results;
}
async function protectedState() {
  return JSON.stringify(
    await Promise.all(
      [
        "auth_users",
        "auth_sessions",
        "auth_password_reset_tokens",
        "user_workbench_snapshots",
      ].map((table) => rows(`SELECT * FROM ${table} ORDER BY 1`)),
    ),
  );
}

test("real D1 excludes promoted accounts and rejects tickets signed before promotion", async () => {
  const token = await issue();
  await DB.prepare("INSERT INTO platform_owner VALUES(1,?,'synthetic-owner')")
    .bind(alice.id)
    .run();
  const before = await protectedState();
  const list = await call("list");
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.value.map((account) => account.id),
    [bob.id],
  );
  for (const [kind, value] of [
    ["issue", linkInput],
    ["direct", passwordInput],
    ["redeem", { token, ...passwordInput, now }],
  ]) {
    const denied = await call(kind, value);
    assert.equal(denied.status, 400);
    assert.equal(await protectedState(), before);
  }
});

test("real D1 detects promotion between target read and final atomic batch", async () => {
  const token = await issue();
  const before = await protectedState();
  const denied = await call(
    "redeem",
    { token, ...passwordInput, now },
    { promoteBeforeCommit: true, accountId: alice.id },
  );
  assert.equal(denied.status, 400);
  assert.equal(await protectedState(), before);
  assert.equal(
    (
      await rows(
        "SELECT * FROM account_capability_grants WHERE user_id=?",
        alice.id,
      )
    ).length,
    1,
  );
});

for (const phase of ["approved", "succeeded"]) {
  for (const failure of ["ABORT", "IGNORE"]) {
    test(`real D1 audit ${phase} ${failure} rolls back/reset-fences every mutation`, async () => {
      const token = await issue();
      await DB.prepare(
        `CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON account_admin_audit WHEN NEW.phase='${phase}' BEGIN SELECT RAISE(${failure}${failure === "ABORT" ? ",'synthetic audit failure'" : ""}); END`,
      ).run();
      const before = await protectedState();
      for (const [kind, value] of [
        ["direct", passwordInput],
        ["issue", linkInput],
        ["redeem", { token, ...passwordInput, now }],
      ]) {
        const denied = await call(kind, value);
        assert.equal(denied.status, 503);
        assert.equal(await protectedState(), before);
      }
    });
  }
}

test("real D1 admits a single concurrent redemption with two matching durable audit events", async () => {
  const token = await issue();
  const study = JSON.stringify(
    await rows("SELECT * FROM user_workbench_snapshots ORDER BY 1"),
  );
  const results = await Promise.all([
    call("redeem", { token, ...passwordInput, now }),
    call("redeem", { token, ...passwordInput, now }),
  ]);
  assert.equal(results.filter((result) => result.status === 200).length, 1);
  assert.ok(results.every((result) => [200, 400, 429].includes(result.status)));
  assert.equal(
    (await rows("SELECT * FROM auth_password_reset_tokens")).length,
    0,
  );
  assert.equal(
    (await rows("SELECT * FROM auth_sessions WHERE user_id=?", alice.id))
      .length,
    0,
  );
  assert.equal(
    (await rows("SELECT * FROM auth_sessions WHERE user_id=?", bob.id)).length,
    1,
  );
  assert.equal(
    JSON.stringify(
      await rows("SELECT * FROM user_workbench_snapshots ORDER BY 1"),
    ),
    study,
  );
  const updated = (
    await rows("SELECT password_hash FROM auth_users WHERE id=?", alice.id)
  )[0];
  assert.equal(await verifyPassword(newPassword, updated.password_hash), true);
  const events = await rows(
    "SELECT * FROM account_admin_audit WHERE reason='RESET_LINK_REDEEM' AND phase IN ('approved','succeeded') ORDER BY rowid",
  );
  assert.deepEqual(
    events.map((event) => event.phase),
    ["approved", "succeeded"],
  );
  assert.equal(events[0].request_id, events[1].request_id);
  assert.equal(
    [oldHash, oldPassword, newPassword, token].some((secret) =>
      JSON.stringify(events).includes(secret),
    ),
    false,
  );
});

test("real D1 silently ignored session and sibling-ticket revocations roll back credential/ticket changes", async () => {
  const token = await issue();
  const before = await protectedState();
  await DB.prepare(
    `CREATE TRIGGER synthetic_session_revocation_failure BEFORE DELETE ON auth_sessions
    WHEN OLD.user_id='${alice.id}' BEGIN SELECT RAISE(IGNORE); END`,
  ).run();
  for (const [kind, value] of [
    ["direct", passwordInput],
    ["redeem", { token, ...passwordInput, now }],
  ]) {
    assert.equal((await call(kind, value)).status, 503);
    assert.equal(await protectedState(), before);
  }
  await DB.prepare("DROP TRIGGER synthetic_session_revocation_failure").run();
  await DB.prepare(
    `CREATE TRIGGER synthetic_ticket_revocation_failure BEFORE DELETE ON auth_password_reset_tokens
    WHEN OLD.user_id='${alice.id}' BEGIN SELECT RAISE(IGNORE); END`,
  ).run();
  for (const [kind, value] of [
    ["issue", linkInput],
    ["direct", passwordInput],
    ["redeem", { token, ...passwordInput, now }],
  ]) {
    assert.equal((await call(kind, value)).status, 503);
    assert.equal(await protectedState(), before);
  }
});
