import test from "node:test";
import assert from "node:assert/strict";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import fs from "node:fs";
import { fixture } from "./fixtures/ordinary-maintenance-fixture.mjs";
import { ALICE, OWNER } from "./fixtures/stage2-runtime-fixture.mjs";

test("owner retires an ordinary account atomically, releases email and preserves isolation on re-registration", async (t) => {
  const f = await fixture(t);
  await f.setMaintenance(false);
  for (const sql of fs
    .readFileSync("cloud/migrations/0017-invitation-verification.sql", "utf8")
    .replace(/^--.*$/gm, "")
    .split(";")
    .filter((x) => x.trim()))
    await f.run(sql);
  await f.run(
    fs
      .readFileSync("cloud/migrations/0020-scoped-shared-email.sql", "utf8")
      .split("-- statement-breakpoint")[0],
  );
  for (const name of [
    "0014-review-preferences.sql",
    "0015-task-manual-material.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements) await f.run(sql);
  for (const path of [
    "cloud/migrations/0018-tutorial-completion.sql",
    "cloud/migrations/stage3-drafts/0022-private-course-and-manual-unlinks.sql",
    "cloud/migrations/stage2-drafts/0024-large-upload.sql",
    "drizzle/migrations/0026-exams.sql",
    "drizzle/migrations/0027-exam-ocr-pages.sql",
    "drizzle/migrations/0028-account-erasure.sql",
    "drizzle/migrations/0029-erasure-execution-prefix.sql",
  ]) {
    for (const sql of fs
      .readFileSync(path, "utf8")
      .replace(/^--.*$/gm, "")
      .split(/;(?=\s*(?:CREATE|DROP|$))/)
      .filter((s) => s.trim()))
      await f.run(sql);
  }
  let offline = true;
  const files = new Set([
    "original/" + ALICE + "/file",
    "visual/" + ALICE + "/img",
    "original/" + OWNER + "/safe",
  ]);
  for (const bucket of [f.env.MATERIAL_ORIGINALS, f.env.MATERIAL_CLEAN]) {
    bucket.list = async ({ prefix }) => ({
      objects: [...files]
        .filter((k) => k.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false,
    });
    bucket.delete = async (keys) => {
      if (offline) throw Error();
      keys.forEach((k) => files.delete(k));
    };
  }
  const email = "maintenance1@nottingham.edu.cn";
  await f.run(
    "INSERT INTO verified_account_emails VALUES(?,?,?,?)",
    ALICE,
    email,
    crypto.randomUUID(),
    Date.now(),
  );
  const read = async (sql, ...args) =>
    f.DB.prepare(sql)
      .bind(...args)
      .first();
  const actorCsrf = async (actor) =>
    (await (await f.call("/auth/me", { actor })).json()).csrfToken;
  const csrf = await actorCsrf(OWNER);
  const input = {
    contractVersion: "unnc-stage2-v1",
    targetAccountId: ALICE,
    operationId: crypto.randomUUID(),
    confirmUsername: "Alice_Demo",
    expectedRevision: "g:ungranted.o:-",
  };
  const send = (data = input, actor = OWNER, token = csrf) =>
    f.call("/api/local/v2/admins/deactivate", {
      actor,
      method: "POST",
      headers: {
        "X-Workbench-CSRF": token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
    });
  assert.equal((await send(input, ALICE, await actorCsrf(ALICE))).status, 403);
  assert.equal((await send(input, OWNER, "invalid")).status, 403);
  assert.equal((await send({ ...input, targetAccountId: OWNER })).status, 403);
  assert.equal(
    (await send({ ...input, confirmUsername: "Bob_Demo" })).status,
    409,
  );
  await f.run(
    "CREATE TRIGGER block_release BEFORE DELETE ON verified_account_emails BEGIN SELECT RAISE(ABORT,'forced'); END;",
  );
  assert.equal((await send()).status, 503);
  assert.equal((await f.call("/auth/me", { actor: ALICE })).status, 200);
  assert.equal(
    await read("SELECT * FROM account_lifecycle WHERE user_id=?", ALICE),
    null,
  );
  await f.run("DROP TRIGGER block_release");
  const execution =
    "stage2-budget:execution." + ALICE + "." + crypto.randomUUID();
  await f.run(
    "INSERT INTO workbench_snapshot VALUES(?,?)",
    execution,
    JSON.stringify({
      state: "complete",
      result: { usage: { totalTokens: 123 } },
      receipt: { output: "private", capture: { rawResponse: "secret" } },
    }),
  );
  await f.run(
    "INSERT INTO account_file_writes VALUES(?,?,unixepoch()+3600)",
    ALICE,
    "in-flight",
  );
  assert.equal((await send()).status, 503);
  assert.equal((await f.call("/auth/me", { actor: ALICE })).status, 200);
  await f.run("DELETE FROM account_file_writes WHERE user_id=?", ALICE);
  const sessionId = crypto.randomUUID(),
    revision = crypto.randomUUID(),
    op = crypto.randomUUID(),
    requestHash = "0".repeat(64);
  const session = {
    ownerId: ALICE,
    sessionId,
    revision,
    state: "active",
    createdAt: "2026-11-01",
    updatedAt: "2026-11-01",
    answer: "private",
  };
  await f.run(
    "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
    ALICE,
    sessionId,
    revision,
    session.state,
    session.createdAt,
    session.updatedAt,
    JSON.stringify(session),
  );
  await f.run(
    "INSERT INTO private_learning_operations VALUES(?,?,?,?,?,?,?,?)",
    ALICE,
    "save",
    op,
    requestHash,
    sessionId,
    revision,
    JSON.stringify({
      status: "saved",
      operationId: op,
      requestHash,
      sessionId,
      revision,
    }),
    JSON.stringify({ version: 1, session }),
  );
  const tombstone = {
    ownerId: ALICE,
    sessionId: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    state: "archived",
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    erased: true,
  };
  for (const item of [
    tombstone,
    { ...tombstone, sessionId: crypto.randomUUID(), answer: "private" },
  ]) {
    await f.run(
      "INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)",
      ALICE,
      item.sessionId,
      item.revision,
      item.state,
      item.createdAt,
      item.updatedAt,
      JSON.stringify(item),
    );
  }
  await f.run(`CREATE TRIGGER private_learning_erased_no_delete BEFORE DELETE ON private_learning_sessions
    WHEN OLD.session_id='${tombstone.sessionId}' AND json_extract(OLD.payload,'$.erased')=1
    BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END;`);
  await assert.rejects(
    f.run("DELETE FROM private_learning_operations WHERE owner_id=?", ALICE),
  );
  assert.equal((await send()).status, 503);
  assert.equal((await f.call("/auth/me", { actor: ALICE })).status, 401);
  assert.equal(
    await read(
      "SELECT * FROM private_learning_operations WHERE owner_id=?",
      ALICE,
    ),
    null,
  );
  assert.equal(
    await read("SELECT * FROM workbench_snapshot WHERE id=?", execution),
    null,
  );
  const { accounting } = await read(
    "SELECT accounting FROM account_erasure_billing WHERE user_id=?",
    ALICE,
  );
  assert.equal(JSON.parse(accounting).usage.totalTokens, 123);
  assert.doesNotMatch(accounting, /private|secret/);
  await assert.rejects(
    f.run("INSERT INTO workbench_snapshot VALUES(?,?)", execution, "{}"),
  );
  assert.deepEqual(
    await read(
      "SELECT count(*) AS n,min(payload) AS marker FROM private_learning_sessions WHERE owner_id=?",
      ALICE,
    ),
    { n: 1, marker: JSON.stringify(tombstone) },
  );
  await f.run(
    "INSERT INTO workbench_snapshot VALUES(?,?)",
    "stage2-budget:execution." + OWNER + "." + crypto.randomUUID(),
    "{}",
  );
  const pending = await (
    await f.call("/api/local/v2/admins/target?username=alice_demo", {
      actor: OWNER,
    })
  ).json();
  assert.equal(pending.target.grantRevision, "erasing:" + input.operationId);
  offline = false;
  const result = await send({
    ...input,
    expectedRevision: pending.target.grantRevision,
    confirmUsername: pending.target.username,
  });
  assert.deepEqual([...files], ["original/" + OWNER + "/safe"]);
  assert.equal(result.status, 200, await result.clone().text());
  const receipt = await result.json();
  assert.equal(receipt.targetAccountId, ALICE);
  assert.equal((await f.call("/auth/me", { actor: ALICE })).status, 401);
  assert.equal(
    await read("SELECT * FROM verified_account_emails WHERE user_id=?", ALICE),
    null,
  );
  assert.equal(
    (await read("SELECT student_email FROM auth_users WHERE id=?", ALICE))
      .student_email,
    null,
  );
  const registration = await f.form("/auth/register", {
    username: "fresh_demo",
    password: "synthetic-only",
    confirmPassword: "synthetic-only",
    registrationPassword: "synthetic-registration",
  });
  const created = await f.call("/auth/register", registration);
  assert.equal(created.status, 303, await created.clone().text());
  assert.deepEqual(await (await send()).json(), receipt);
  assert.equal(
    (await send({ ...input, confirmUsername: "other_user" })).status,
    409,
  );
  const next = await read(
    "SELECT user_id FROM verified_account_emails WHERE email=?",
    email,
  );
  assert.ok(next && next.user_id !== ALICE);
  assert.equal(
    await read(
      "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
      ALICE,
    ),
    null,
  );
  assert.ok(
    await read(
      "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
      next.user_id,
    ),
  );
});
