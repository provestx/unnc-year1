import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fixedErasureCommand } from "../scripts/fixed-learning-erasure-command.mjs";
import {
  fixedErasure,
  fixedErasureCommandInsert,
  fixedErasureCommandQuery,
} from "../cloud/learning/fixed-erasure.ts";
const secret = "SYNTHETIC_CREDENTIAL_MUST_NOT_LEAK";
const sha = "a".repeat(40),
  env = {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: "provestx/unnc-year1",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    EXPECTED_SHA: sha,
    ERASURE_MANIFEST_SHA: fixedErasure.manifestSha256,
    FIXED_ERASURE_APPLY: "true",
    CLOUDFLARE_API_TOKEN: secret,
  };
const json = (value) =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
  });
function fixture(t, { lost = false, version = sha } = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE auth_users(id TEXT PRIMARY KEY);");
  db.exec(
    fs.readFileSync(
      new URL("../cloud/migrations/0009-private-learning.sql", import.meta.url),
      "utf8",
    ),
  );
  const calls = [];
  let inserts = 0;
  const request = async (url, options) => {
    calls.push({ url, options });
    if (url === "https://unncstudy.online/api/public/app-version") {
      assert.equal(options.method, "GET");
      assert.equal(options.headers, undefined);
      return json({ version: "synthetic", commit: version });
    }
    assert.equal(
      url,
      "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query",
    );
    const { sql, params } = JSON.parse(options.body);
    assert.equal(options.redirect, "error");
    const read = sql.startsWith("SELECT "),
      statement = db.prepare(sql);
    const rows = read ? statement.all(...params) : [];
    if (!read) statement.run(...params);
    if (sql === fixedErasureCommandInsert) {
      inserts++;
      if (lost) throw new Error(secret);
    }
    return json({
      success: true,
      result: [
        {
          success: true,
          results: rows,
          meta: { rows_written: read ? 0 : 1, changed_db: !read },
        },
      ],
    });
  };
  return {
    db,
    request,
    calls,
    get inserts() {
      return inserts;
    },
  };
}
test("default is zero IO; wrong branch/source/manifest/credentials cannot register any command", async () => {
  const result = await fixedErasureCommand({
    env: {},
    request: () => assert.fail("no IO"),
  });
  assert.equal(result.status, "prepared");
  assert.equal(result.mutationsRun, false);
  for (const patch of [
    { GITHUB_REF: "refs/heads/other" },
    { EXPECTED_SHA: "b".repeat(40) },
    { ERASURE_MANIFEST_SHA: "f".repeat(64) },
    { GITHUB_EVENT_NAME: "push" },
    { CLOUDFLARE_API_TOKEN: "" },
  ]) {
    const r = await fixedErasureCommand({
      env: { ...env, ...patch },
      request: () => assert.fail("no IO"),
    });
    assert.equal(r.status, "failed");
    assert.equal(r.code, "ERASURE_RUNNER_CONTEXT_REQUIRED");
  }
});
test("exact deployed support is required before any D1/schema IO; credentials never go to public endpoint", async (t) => {
  const f = fixture(t, { version: "b".repeat(40) });
  const r = await fixedErasureCommand({ env, request: f.request });
  assert.deepEqual(r, {
    status: "failed",
    code: "ERASURE_SUPPORT_NOT_DEPLOYED",
  });
  assert.equal(f.calls.length, 1);
});
test("fixed schema and command only; duplicate/lost responses read the durable identity without another insert", async (t) => {
  for (const lost of [false, true]) {
    const f = fixture(t, { lost });
    const r = await fixedErasureCommand({
      env: { ...env, SQL: "DELETE FROM auth_users", OWNER_ID: "other" },
      request: f.request,
    });
    assert.equal(r.status, "queued");
    assert.equal(f.inserts, 1);
    assert.ok(!JSON.stringify(r).includes(secret));
    assert.equal(
      f.db.prepare("SELECT owner_id FROM private_learning_fixed_erasure").get()
        .owner_id,
      fixedErasure.ownerId,
    );
    const again = await fixedErasureCommand({ env, request: f.request });
    assert.equal(again.status, "queued");
    assert.equal(f.inserts, 1);
    assert.ok(
      f.calls.every(
        (c) =>
          !c.options.body ||
          !JSON.parse(c.options.body).sql.includes("DELETE FROM auth_users"),
      ),
    );
  }
});
test("verify-only performs SELECTs and returns success only from exact completion receipt", async (t) => {
  const f = fixture(t);
  await fixedErasureCommand({ env, request: f.request });
  f.calls.length = 0;
  const waiting = await fixedErasureCommand({
    env: {
      ...env,
      FIXED_ERASURE_APPLY: "false",
      FIXED_ERASURE_VERIFY_ONLY: "true",
    },
    request: f.request,
  });
  assert.equal(waiting.status, "queued");
  assert.ok(
    f.calls
      .filter((c) => c.options.body)
      .every((c) => JSON.parse(c.options.body).sql.startsWith("SELECT ")),
  );
  const receipt = {
    status: "erased",
    manifestSha256: fixedErasure.manifestSha256,
    ownerId: fixedErasure.ownerId,
    sessions: 17,
    preservedModelCalls: 13,
  };
  f.db
    .prepare(
      "UPDATE private_learning_fixed_erasure SET state='complete',completed_at='now',receipt=?",
    )
    .run(JSON.stringify(receipt));
  f.calls.length = 0;
  const done = await fixedErasureCommand({
    env: { ...env, FIXED_ERASURE_VERIFY_ONLY: "true" },
    request: f.request,
  });
  assert.equal(done.status, "erased");
  assert.equal(f.inserts, 1);
  assert.ok(
    f.calls
      .filter((c) => c.options.body)
      .every((c) => JSON.parse(c.options.body).sql.startsWith("SELECT ")),
  );
  assert.throws(
    () =>
      f.db.exec(
        "UPDATE private_learning_fixed_erasure SET state='approved',completed_at=NULL,receipt=NULL",
      ),
    /immutable/,
  );
});
test("safe failures never emit raw response, SQL errors, credential values or automatically resend writes", async (t) => {
  const f = fixture(t);
  for (const request of [
    async () => {
      throw new Error(secret);
    },
    async () => new Response(secret, { status: 403 }),
  ]) {
    const r = await fixedErasureCommand({ env, request });
    assert.equal(r.status, "failed");
    assert.ok(!JSON.stringify(r).includes(secret));
  }
  const r = await fixedErasureCommand({
    env,
    request: async (url, o) => {
      if (url.includes("unncstudy.online")) return f.request(url, o);
      return json({
        success: true,
        result: [
          {
            success: true,
            results: [],
            meta: { rows_written: 1, changed_db: true },
          },
        ],
      });
    },
  });
  assert.equal(r.status, "failed");
  assert.ok(!JSON.stringify(r).includes(secret));
});

test("expired approved command is reported explicitly without resending or renewing it", async (t) => {
  const f = fixture(t);
  await fixedErasureCommand({ env, request: f.request });
  const before = f.inserts;
  const result = await fixedErasureCommand({
    env: { ...env, FIXED_ERASURE_VERIFY_ONLY: "true" },
    request: async (url, options) => {
      const response = await f.request(url, options);
      if (
        options.body &&
        JSON.parse(options.body).sql === fixedErasureCommandQuery
      ) {
        const body = await response.json();
        body.result[0].results[0].deadline_ms = Date.now() - 1;
        return json(body);
      }
      return response;
    },
  });
  assert.deepEqual(result, {
    status: "failed",
    code: "ERASURE_COMMAND_EXPIRED",
  });
  assert.equal(f.inserts, before);
});
test("manual main/SHA pinned workflow defaults to no IO and only polls after apply; no new token or general target input", () => {
  const text = fs.readFileSync(
    new URL(
      "../../../.github/workflows/fixed-learning-erasure.yml",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(text, /default: false/);
  assert.match(text, /inputs.expected_sha == github.sha/);
  assert.match(text, /github.ref == 'refs\/heads\/main'/);
  assert.match(text, /persist-credentials: false/);
  assert.doesNotMatch(
    text,
    /schedule:|pull_request:|push:|owner_id:|sql:|database_id:|contents: write|actions: write|permissions: write-all/,
  );
  assert.equal((text.match(/secrets\.CLOUDFLARE_API_TOKEN/g) || []).length, 2);
});
