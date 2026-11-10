import { createTestSchema } from "./fixtures/test-schema.mjs";
// Real local D1/FK/immutable-trigger checks; synthetic accounts only.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Miniflare, NoOpLog } from "miniflare";
import {
  cleanupSmokeAccount,
  prepareSmokeAccount,
  SMOKE_KEY,
} from "../scripts/release-smoke-account.mjs";
import {
  bindingDeclarations,
  candidateConfiguration,
  releaseVariables,
} from "../scripts/release-candidate-config.mjs";
import { serializeRetained } from "../scripts/release-retained-upload.mjs";

test("ordinary DeepSeek release refuses a missing secret before upload preparation", async () => {
  let called = false;
  const active = {
    version: {
      resources: {
        bindings: [
          { name: "MODEL_PROVIDER", type: "plain_text", text: "openai" },
        ],
      },
    },
  };
  await assert.rejects(
    serializeRetained({
      active,
      sha: "a".repeat(40),
      run: async () => {
        called = true;
      },
    }),
    /DeepSeek secret binding GRADER_API_KEY is unavailable/,
  );
  assert.equal(called, false);
});

test("DeepSeek switch changes only provider and verifies the selected value", () => {
  const bindings = [
    { name: "MODEL_PROVIDER", type: "plain_text", text: "openai" },
    { name: "GRADER_API_KEY", type: "secret_text" },
    { name: "OTHER_SETTING", type: "plain_text", text: "retained" },
    ...Object.entries(releaseVariables)
      .filter(([name]) => name !== "MODEL_PROVIDER")
      .map(([name, text]) => ({ name, type: "plain_text", text })),
  ];
  const declarations = bindingDeclarations(bindings, { forceDeepSeek: true });
  assert.deepEqual(
    declarations.find((row) => row.name === "MODEL_PROVIDER"),
    { name: "MODEL_PROVIDER", type: "plain_text", text: "deepseek" },
  );
  assert.deepEqual(
    declarations.find((row) => row.name === "GRADER_API_KEY"),
    { name: "GRADER_API_KEY", type: "inherit" },
  );
  const version = (rows) => ({
    resources: {
      bindings: rows,
      script_runtime: { assets: { run_worker_first: true } },
    },
  });
  const current = version(bindings);
  const candidate = version(
    bindings.map((row) =>
      row.name === "MODEL_PROVIDER" ? { ...row, text: "deepseek" } : row,
    ),
  );
  assert.equal(
    candidateConfiguration(current, candidate, { forceDeepSeek: true }).valid,
    true,
  );
  assert.equal(
    candidateConfiguration(current, current, { forceDeepSeek: true }).valid,
    false,
  );
  assert.equal(candidateConfiguration(current, current).valid, true);
});

test("temporary smoke account retires safely in actual D1, including lost write responses", async (t) => {
  const originalEnv = { ...process.env };
  Object.assign(process.env, {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
  });
  t.after(() => {
    for (const key of ["GITHUB_ACTIONS", "GITHUB_EVENT_NAME", "GITHUB_REF"])
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
  });
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "release-smoke-local" },
    d1Persist: false,
    outboundService() {
      throw new Error("External requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const query = (sql, values = []) =>
    db
      .prepare(sql)
      .bind(...values)
      .all();
  for (const statement of createTestSchema().statements) await query(statement);
  const count = async (table) =>
    (await query(`SELECT COUNT(*) AS count FROM ${table}`)).results[0].count;
  const absent = async () =>
    assert.equal(
      (
        await query("SELECT id FROM task_sync_state WHERE id IN (?,?)", [
          SMOKE_KEY,
          "release:smoke-created",
        ])
      ).results.length,
      0,
    );
  let first;
  await t.test(
    "ordinary identity, revocation first, no audit deletion or unrelated changes",
    async () => {
      const other = randomUUID();
      await query(
        "INSERT INTO auth_users VALUES(?,'other_user','UNCHANGED','user',1,NULL)",
        [other],
      );
      const credentials = await prepareSmokeAccount(query);
      first = credentials.id;
      assert.match(first, /^[a-f0-9-]{36}$/);
      const registration = JSON.parse(
        (
          await query("SELECT payload FROM task_sync_state WHERE id=?", [
            SMOKE_KEY,
          ])
        ).results[0].payload,
      );
      assert.deepEqual(Object.keys(registration).sort(), [
        "accountId",
        "expiresAt",
        "username",
      ]);
      assert.equal(registration.accountId, first);
      assert.equal(registration.username, "release_smoke");
      assert.ok(Date.parse(registration.expiresAt) > Date.now());
      await query("INSERT INTO auth_sessions VALUES('token',?,'user',1,2,3)", [
        first,
      ]);
      await query("INSERT INTO auth_password_reset_tokens VALUES(?,?,1,2)", [
        "b".repeat(64),
        first,
      ]);
      const sessionId = randomUUID(),
        revision = randomUUID(),
        operationId = randomUUID(),
        requestHash = "a".repeat(64),
        time = new Date().toISOString();
      const session = {
        ownerId: first,
        sessionId,
        revision,
        state: "active",
        createdAt: time,
        updatedAt: time,
      };
      await query(
        "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
        [
          first,
          sessionId,
          revision,
          "active",
          time,
          time,
          JSON.stringify(session),
        ],
      );
      await query(
        "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
        [
          first,
          "answer",
          operationId,
          requestHash,
          sessionId,
          revision,
          JSON.stringify({
            status: "saved",
            operationId,
            requestHash,
            sessionId,
            revision,
          }),
          JSON.stringify({ version: 1, session }),
        ],
      );
      await query(
        "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES('spent','2026-10-16',?,'practice',?,1,100,50,'settled')",
        [first, requestHash],
      );
      await assert.rejects(
        query("DELETE FROM private_learning_operations WHERE owner_id=?", [
          first,
        ]),
        /immutable/,
      );
      await assert.rejects(
        query("DELETE FROM auth_users WHERE id=?", [first]),
        /FOREIGN KEY/,
      );
      const mutations = [];
      const result = await cleanupSmokeAccount(async (sql, values) => {
        if (/^(DELETE|UPDATE|INSERT)/.test(sql))
          mutations.push({ sql, values });
        return query(sql, values);
      });
      assert.equal(result.status, "retired-audit-links-preserved");
      assert.equal(mutations[0].values[0], SMOKE_KEY);
      await absent();
      const row = (
        await query(
          "SELECT u.username,u.password_hash,l.state FROM auth_users u JOIN account_lifecycle l ON l.user_id=u.id WHERE u.id=?",
          [first],
        )
      ).results[0];
      assert.match(row.username, /^smk_[a-f0-9]{11}$/);
      assert.match(row.password_hash, /^\$scrypt\$/);
      assert.equal(row.state, "deactivated");
      assert.equal(await count("auth_sessions"), 0);
      assert.equal(await count("auth_password_reset_tokens"), 0);
      assert.equal(await count("private_learning_operations"), 1);
      assert.equal(await count("private_learning_sessions"), 1);
      assert.equal(await count("ai_daily_usage"), 1);
      assert.equal(
        (
          await query("SELECT password_hash FROM auth_users WHERE id=?", [
            other,
          ])
        ).results[0].password_hash,
        "UNCHANGED",
      );
      assert.equal((await cleanupSmokeAccount(query)).status, "not-created");
    },
  );
  for (const fragment of [
    "INSERT INTO auth_users",
    "INSERT INTO account_profiles",
    "INSERT INTO task_sync_state(id,payload)",
  ])
    await t.test(`applied write / lost response: ${fragment}`, async () => {
      let lost = false;
      await assert.rejects(
        prepareSmokeAccount(async (sql, values) => {
          const result = await query(sql, values);
          if (!lost && sql.startsWith(fragment)) {
            lost = true;
            throw new Error("Lost write response");
          }
          return result;
        }),
        /Lost write response/,
      );
      assert.equal(lost, true);
      await absent();
      assert.equal(
        (
          await query(
            "SELECT id FROM auth_users WHERE username='release_smoke'",
          )
        ).results.length,
        0,
      );
    });
  await t.test(
    "a new run gets a fresh UUID; unconfirmed cleanup retains its recovery receipt",
    async () => {
      const next = await prepareSmokeAccount(query);
      assert.notEqual(next.id, first);
      await assert.rejects(
        cleanupSmokeAccount(async (sql, values) => {
          if (sql.startsWith("DELETE FROM auth_sessions"))
            throw new Error("Lease lost");
          return query(sql, values);
        }),
        /Lease lost/,
      );
      assert.equal(
        (await query("SELECT id FROM task_sync_state WHERE id=?", [SMOKE_KEY]))
          .results.length,
        0,
      );
      assert.equal(
        (
          await query(
            "SELECT id FROM task_sync_state WHERE id='release:smoke-created'",
          )
        ).results.length,
        1,
      );
      await cleanupSmokeAccount(query);
      await absent();
    },
  );
  await t.test(
    "an existing unregistered release_smoke account is refused untouched",
    async () => {
      const id = randomUUID();
      await query(
        "INSERT INTO auth_users VALUES(?,'release_smoke','DO_NOT_CHANGE','user',2,NULL)",
        [id],
      );
      const before = await count("auth_users");
      await assert.rejects(
        prepareSmokeAccount(query),
        /not created by this workflow/,
      );
      assert.equal(await count("auth_users"), before);
      assert.equal(
        (
          await query(
            "SELECT username,password_hash FROM auth_users WHERE id=?",
            [id],
          )
        ).results[0].password_hash,
        "DO_NOT_CHANGE",
      );
      await absent();
    },
  );
});

test("candidate preserves inherited bindings while adding or overriding exactly three enable flags", () => {
  const version = (bindings) => ({
    resources: {
      bindings,
      script_runtime: {
        assets: {
          html_handling: "auto-trailing-slash",
          run_worker_first: true,
        },
      },
    },
  });
  const inherited = [
    { name: "ASSETS", type: "assets" },
    { name: "DB", type: "d1", id: "SYNTHETIC_DB", database_id: "SYNTHETIC_DB" },
    {
      name: "MATERIAL_ORIGINALS",
      type: "r2_bucket",
      bucket_name: "SYNTHETIC_ORIGINAL",
    },
    {
      name: "MATERIAL_CLEAN",
      type: "r2_bucket",
      bucket_name: "SYNTHETIC_CLEAN",
    },
    { name: "SESSION_SECRET", type: "secret_text" },
  ];
  const desired = Object.entries(releaseVariables).map(([name, text]) => ({
    name,
    type: "plain_text",
    text,
  }));
  const candidate = version([...inherited, ...desired]);
  for (const previousFlags of [
    [],
    desired.map((row) => ({ ...row, text: "old" })),
  ]) {
    const result = candidateConfiguration(
      version([...inherited, ...previousFlags]),
      candidate,
    );
    assert.equal(result.valid, true);
    assert.equal(result.intentionalAdded.length, previousFlags.length ? 0 : 3);
    assert.equal(
      result.intentionalOverridden.length,
      previousFlags.length ? 3 : 0,
    );
    assert.doesNotMatch(JSON.stringify(result), /secret-value|"text"/);
  }
  for (const bindings of [
    candidate.resources.bindings.slice(1),
    [...inherited, ...desired.slice(1)],
    [...inherited, ...desired.map((row) => ({ ...row, text: "wrong" }))],
  ])
    assert.equal(
      candidateConfiguration(version(inherited), version(bindings)).valid,
      false,
    );
});
