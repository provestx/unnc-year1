import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  inventory,
  inventorySql,
  categories,
  validateInventoryRows,
  fixedPlan,
  plannedAccounts,
  originalSnapshot,
} from "../scripts/fixed-learning-record-inventory.mjs";

const secret = "PRIVATE_ANSWER_REPORT_OR_CREDENTIAL_MUST_NOT_BE_RETURNED";
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "provestx/unnc-year1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: "a".repeat(40),
  EXPECTED_SHA: "a".repeat(40),
  CLOUDFLARE_API_TOKEN: secret,
};
function fixture(t, { second = true, fixedIds = false } = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE COLLATE NOCASE);",
  );
  db.exec(
    fs.readFileSync(new URL("../cloud/schema.sql", import.meta.url), "utf8"),
  );
  db.exec(
    fs.readFileSync(
      new URL("../cloud/migrations/0009-private-learning.sql", import.meta.url),
      "utf8",
    ),
  );
  const owners = {
    provest: fixedIds ? plannedAccounts.provest : randomUUID(),
    provestx: fixedIds ? plannedAccounts.provestx : randomUUID(),
    unrelated: randomUUID(),
  };
  for (const [username, id] of Object.entries(owners))
    if (second || username !== "provestx")
      db.prepare("INSERT INTO auth_users VALUES(?,?)").run(
        id,
        username === "provest" ? "Provest" : username,
      );
  function session(
    owner,
    mode,
    {
      historical = false,
      archived = false,
      answers = true,
      basis = null,
      createdAt = "2026-10-24T00:00:00.000Z",
    } = {},
  ) {
    const id = randomUUID(),
      revision = randomUUID(),
      answerId = randomUUID(),
      now = createdAt;
    const payload = {
      ownerId: owner,
      sessionId: id,
      revision,
      state: archived ? "archived" : "active",
      createdAt: now,
      updatedAt: now,
      ...(mode === undefined ? {} : { mode }),
      answers: answers
        ? [{ answerId, text: secret, grade: { report: { feedback: secret } } }]
        : [],
      ...(basis ? { guided: { basis: { sessionId: basis } } } : {}),
    };
    db.prepare(
      "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
    ).run(
      owner,
      id,
      revision,
      payload.state,
      now,
      now,
      JSON.stringify(payload),
    );
    const operationId = randomUUID(),
      hash = "b".repeat(64);
    const receipt = {
      status: "saved",
      operationId,
      requestHash: hash,
      sessionId: id,
      revision,
    };
    const evidence = {
      version: 1,
      session: { ...payload, ...(historical ? { mode: "mastery" } : {}) },
    };
    db.prepare(
      "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      owner,
      "save",
      operationId,
      hash,
      id,
      revision,
      JSON.stringify(receipt),
      JSON.stringify(evidence),
    );
    return { id, revision, answerId, payload };
  }
  return { db, owners, session, rows: () => db.prepare(inventorySql).all() };
}
const response = (rows, meta = { rows_written: 0, changed_db: false }) =>
  new Response(
    JSON.stringify({
      success: true,
      result: [{ success: true, meta, results: rows }],
    }),
    { headers: { "content-type": "application/json" } },
  );

test("actual SQL separates raw and historical mastery, unresolved recall, missing and invalid modes; isolates accounts and never returns bodies", (t) => {
  const f = fixture(t),
    owner = f.owners.provest;
  f.session(owner, "mastery");
  f.session(owner, "recall", { historical: true, archived: true });
  const parent = f.session(owner, "recall");
  f.session(owner, undefined, { historical: true });
  f.session(owner, undefined);
  f.session(owner, "drill", { basis: parent.id });
  f.session(owner, "drill", { basis: randomUUID() });
  f.session(owner, "understanding");
  f.session(owner, null);
  f.session(owner, "unexpected");
  f.session(f.owners.provestx, "understanding", { answers: false });
  for (let n = 0; n < 5; n++) f.session(f.owners.unrelated, "mastery");
  const before = f.db.prepare("SELECT total_changes() AS n").get().n;
  const rows = f.rows(),
    accounts = validateInventoryRows(rows);
  const a = accounts.find((a) => a.username === "provest");
  assert.equal(a.accountId, owner);
  assert.equal(a.namedImmutableTriggers, 3);
  const group = Object.fromEntries(a.categories.map((c) => [c.category, c]));
  for (const category of categories)
    assert.equal(
      group[category].sessions,
      category === "drill" || category === "unrecognized_mode" ? 2 : 1,
    );
  assert.equal(group.recall_with_mastery_evidence.archived, 1);
  assert.equal(group.drill.basisParentPresent, 1);
  assert.equal(group.drill.basisParentMissing, 1);
  for (const g of a.categories) {
    assert.equal(g.answers, g.sessions);
    assert.equal(g.reports, g.sessions);
    assert.equal(g.operationSnapshots, g.sessions);
  }
  assert.equal(
    accounts
      .find((a) => a.username === "provestx")
      .categories.reduce((n, g) => n + g.sessions, 0),
    1,
  );
  assert.equal(f.db.prepare("SELECT total_changes() AS n").get().n, before);
  assert.ok(!JSON.stringify(rows).includes(secret));
  assert.ok(!JSON.stringify(accounts).includes(secret));
  assert.throws(
    () => f.db.exec("DELETE FROM private_learning_operations"),
    /immutable/,
  );
});

test("counts associated projections, pending/unknown calls, task candidates and only UUID-owned legacy rows", (t) => {
  const f = fixture(t),
    owner = f.owners.provest;
  const s = f.session(owner, "mastery");
  f.db.prepare("INSERT INTO private_learning_mastery VALUES(?,?,?,?,?)").run(
    owner,
    "key",
    s.revision,
    s.id,
    JSON.stringify({
      ownerId: owner,
      key: "key",
      revision: s.revision,
      sessionId: s.id,
      private: secret,
    }),
  );
  for (const state of ["pending", "unknown", "complete"]) {
    const attemptId = randomUUID();
    f.db
      .prepare("INSERT INTO private_learning_model_calls VALUES(?,?,?,?,?)")
      .run(
        attemptId,
        owner,
        s.id,
        state,
        JSON.stringify({
          version: 1,
          start: {
            attemptId,
            ownerId: owner,
            resource: { kind: "learning_session", id: s.id },
          },
          private: secret,
        }),
      );
  }
  for (const [who, id] of [
    [owner, "site_" + s.answerId],
    [f.owners.provestx, "site_" + s.answerId],
  ])
    f.db
      .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
      .run(
        "site-tasks:" + who,
        JSON.stringify({ tasks: [{ id, title: secret }] }),
      );
  for (const [who, id] of [
    [owner, "own"],
    ["admin", "global-admin"],
    ["personal", "global-personal"],
    [f.owners.provestx, "other"],
  ]) {
    f.db
      .prepare("INSERT INTO cloud_sessions VALUES(?,?,?,?,?,?)")
      .run(id, who, "now", "now", "complete", secret);
    f.db
      .prepare(
        "INSERT INTO cloud_reviews(session_id,status,result) VALUES(?,?,?)",
      )
      .run(id, "graded", secret);
    f.db
      .prepare("INSERT INTO practice_archives VALUES(?,?,?,?,?)")
      .run(id, "now", null, "v", "op");
  }
  const rows = f.rows(),
    a = validateInventoryRows(rows).find((a) => a.username === "provest");
  const group = a.categories.find((c) => c.category === "raw_mastery");
  assert.equal(group.masteryProjections, 1);
  assert.equal(group.modelCalls, 3);
  assert.equal(group.pendingModelCalls, 1);
  assert.equal(group.unknownModelCalls, 1);
  assert.equal(group.answerIdKeyedTaskCandidates, 1);
  assert.deepEqual(a.legacy, { sessions: 1, reports: 1, archived: 1 });
  assert.ok(!JSON.stringify(rows).includes(secret));
});

test("missing account remains null, existing empty account is genuinely zero", async (t) => {
  const f = fixture(t, { second: false });
  const report = await inventory({
    env,
    request: async () => response(f.rows()),
  });
  assert.equal(report.status, "incomplete");
  assert.equal(report.accounts[0].status, "matched");
  assert.ok(report.accounts[0].categories.every((g) => g.sessions === 0));
  assert.deepEqual(report.accounts[1], {
    username: "provestx",
    matches: 0,
    snapshotAt: report.accounts[0].snapshotAt,
    namedImmutableTriggers: 3,
    status: "not_found",
    accountId: null,
    categories: null,
    legacy: null,
    manifest: null,
  });
});

test("fixed plan returns only the 17 pre-snapshot IDs/revisions, preserves later sessions and binds exact owner identities", async (t) => {
  const f = fixture(t, { fixedIds: true }),
    owner = f.owners.provestx,
    ids = [];
  for (let n = 0; n < 14; n++)
    ids.push(f.session(owner, undefined, { archived: n === 0 }).id);
  for (let n = 0; n < 3; n++) ids.push(f.session(owner, "drill").id);
  const later = f.session(owner, undefined, {
    createdAt: "2026-10-24T08:00:00.000Z",
  });
  const laterDrill = f.session(owner, "drill", {
    createdAt: "2026-10-24T08:00:00.000Z",
    basis: ids[0],
  });
  f.session(f.owners.unrelated, "drill");
  const before = f.db.prepare("SELECT total_changes() AS n").get().n;
  const report = await inventory({
    env,
    requirePlan: true,
    request: async () => response(f.rows()),
  });
  assert.equal(report.status, "success");
  assert.equal(report.plan.ownerId, plannedAccounts.provestx);
  assert.equal(report.plan.originalSnapshot, originalSnapshot);
  assert.equal(report.plan.sessionCount, 17);
  assert.equal(report.plan.mutationAuthorized, false);
  assert.match(report.plan.manifestSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(
    report.plan.sessions.map((s) => s.sessionId).sort(),
    ids.sort(),
  );
  assert.ok(!report.plan.sessions.some((s) => s.sessionId === later.id));
  assert.ok(!report.plan.sessions.some((s) => s.sessionId === laterDrill.id));
  assert.equal(report.plan.totals.externalDrillReferences, 1);
  assert.equal(report.plan.totals.answers, 17);
  assert.equal(report.plan.totals.reports, 17);
  assert.equal(report.plan.totals.archived, 1);
  assert.equal(
    report.accounts
      .find((a) => a.username === "provestx")
      .categories.find(
        (c) => c.category === "missing_mode_without_mastery_evidence",
      ).sessions,
    15,
  );
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.equal(f.db.prepare("SELECT total_changes() AS n").get().n, before);
});

test("changed identities, missing IDs, duplicate revisions and expanded pre-snapshot scope cannot yield an executable plan", async (t) => {
  const f = fixture(t, { fixedIds: true });
  for (let n = 0; n < 14; n++) f.session(f.owners.provestx, undefined);
  for (let n = 0; n < 3; n++) f.session(f.owners.provestx, "drill");
  const accounts = validateInventoryRows(f.rows());
  assert.equal(fixedPlan(accounts).sessionCount, 17);
  const changed = structuredClone(accounts);
  changed.find((a) => a.username === "provestx").accountId = randomUUID();
  assert.throws(() => fixedPlan(changed), /PLAN_SCOPE_CHANGED/);
  const missing = structuredClone(accounts);
  missing.find((a) => a.username === "provestx").manifest.pop();
  assert.throws(() => fixedPlan(missing), /PLAN_SCOPE_CHANGED/);
  const rows = f.rows(),
    row = rows.find((a) => a.username === "provestx"),
    manifest = JSON.parse(row.manifest);
  manifest[1].sessionId = manifest[0].sessionId;
  row.manifest = JSON.stringify(manifest);
  assert.throws(() => validateInventoryRows(rows), /INVALID_AGGREGATE/);
  f.session(f.owners.provestx, undefined);
  assert.deepEqual(
    await inventory({
      env,
      requirePlan: true,
      request: async () => response(f.rows()),
    }),
    { status: "failed", code: "INVALID_AGGREGATE" },
  );
});

test("one fixed request on exact reviewed main; no SQL, usernames or endpoint accepted from environment", async (t) => {
  const f = fixture(t);
  let calls = 0;
  const report = await inventory({
    env: {
      ...env,
      SQL: "DELETE FROM auth_users",
      ACCOUNT: "unrelated",
      DATABASE_ID: "other",
    },
    request: async (url, options) => {
      calls++;
      assert.match(
        url,
        /\/d1\/database\/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6\/query$/,
      );
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.deepEqual(JSON.parse(options.body), {
        sql: inventorySql,
        params: [],
      });
      return response(f.rows());
    },
  });
  assert.equal(calls, 1);
  assert.equal(report.status, "success");
  assert.equal(report.sourceSha, env.GITHUB_SHA);
  assert.ok(!JSON.stringify(report).includes(secret));
  for (const patch of [
    { GITHUB_REF: "refs/heads/other" },
    { EXPECTED_SHA: "b".repeat(40) },
    { GITHUB_ACTIONS: "false" },
    { GITHUB_REPOSITORY: "other/repo" },
    { GITHUB_EVENT_NAME: "push" },
    { CLOUDFLARE_API_TOKEN: "" },
  ]) {
    assert.deepEqual(
      await inventory({
        env: { ...env, ...patch },
        request: () => assert.fail("must not send"),
      }),
      { status: "failed", code: "RUNNER_CONTEXT_REQUIRED" },
    );
  }
});

test("safe failures reject unproven reads, malformed aggregates, raw exception/response bodies and oversized output without retry", async (t) => {
  const f = fixture(t);
  for (const request of [
    async () => {
      throw new Error(secret);
    },
    async () => new Response(secret, { status: 403 }),
    async () =>
      new Response(secret, { headers: { "content-type": "application/json" } }),
    async () => response(f.rows(), { rows_written: 1, changed_db: true }),
    async () => response(f.rows(), {}),
    async () => response([{ private: secret }]),
    async () =>
      new Response(" ".repeat(131073), {
        headers: { "content-type": "application/json" },
      }),
  ]) {
    let calls = 0;
    const report = await inventory({
      env,
      request: async (...args) => {
        calls++;
        return request(...args);
      },
    });
    assert.equal(report.status, "failed");
    assert.equal(calls, 1);
    assert.ok(!JSON.stringify(report).includes(secret));
  }
  const good = f.rows();
  for (const mutate of [
    (r) => {
      r[0].username = "unrelated";
    },
    (r) => {
      r[1].username = "provest";
    },
    (r) => {
      r[0].accountId = secret;
    },
    (r) => {
      r[0].extra = secret;
    },
    (r) => {
      r[0].matches = 0;
    },
    (r) => {
      r[0].categories = '[{"category":"drill","sessions":1}]';
    },
  ]) {
    const rows = structuredClone(good);
    mutate(rows);
    assert.equal(
      (await inventory({ env, request: async () => response(rows) })).status,
      "failed",
    );
  }
});

test("workflow is manual/main/SHA pinned, has no account or SQL input, and reuses the existing secret only in read step", () => {
  const workflow = fs.readFileSync(
    new URL(
      "../../../.github/workflows/learning-record-inventory.yml",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /inputs\.expected_sha == github\.sha/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /persist-credentials: false/);
  assert.equal((workflow.match(/secrets\./g) || []).length, 1);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.doesNotMatch(
    workflow,
    /schedule:|pull_request:|push:|wrangler|npm |publish-site|owner-operation|upload-artifact/,
  );
});
