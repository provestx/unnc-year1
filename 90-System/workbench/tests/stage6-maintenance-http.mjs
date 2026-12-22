// Actual disposable D1/HTTP with maintenance bound before runtime creation.
// Explicit synthetic identities/source/transport; no external or paid model.
import { test } from "node:test";
import { AsyncResource } from "node:async_hooks";
import assert from "node:assert/strict";
import {
  stage6Fixture,
  ALICE,
  BOB,
} from "./fixtures/stage6-runtime-fixture.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";

const contractVersion = "unnc-stage2-v1";
const uuid = () => crypto.randomUUID();
const mutation = (value) => ({ contractVersion, ...value });
const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
async function json(response, status = 200) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  return JSON.parse(text);
}
function privateHeaders(response, pdf = false) {
  assert.match(response.headers.get("Cache-Control"), /private/);
  if (pdf) {
    assert.equal(response.headers.get("Content-Type"), "application/pdf");
    assert.equal(
      response.headers.get("Cache-Control"),
      "private, no-cache, must-revalidate",
    );
    assert.match(response.headers.get("ETag"), /^"[a-f0-9]{64}"$/);
  } else assert.match(response.headers.get("Cache-Control"), /no-store/);
  assert.match(response.headers.get("Vary"), /Cookie/i);
}
async function count(f, table, where = "", values = []) {
  return (
    await f.DB.prepare("SELECT COUNT(*) n FROM " + quote(table) + " " + where)
      .bind(...values)
      .first()
  ).n;
}
async function digest(f, { business = false } = {}) {
  const tables = (
    await f.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_METADATA','_cf_KV') ORDER BY name",
    ).all()
  ).results;
  const data = [];
  for (const { name } of tables) {
    if (
      business &&
      [
        "auth_sessions",
        "release_maintenance",
        "release_maintenance_operations",
        "release_backup_evidence",
      ].includes(name)
    )
      continue;
    data.push([
      name,
      (await f.DB.prepare("SELECT * FROM " + quote(name)).all()).results
        .map((row) => JSON.stringify(row))
        .sort(),
    ]);
  }
  return f.api.requestHash(data);
}
async function effects(f) {
  return {
    database: await digest(f),
    queue: await f.api.requestHash(f.jobs),
    storage: await f.api.requestHash(
      await Promise.all(
        [...f.objects]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(async ([key, bytes]) => [key, await f.api.bytesHash(bytes)]),
      ),
    ),
    sends: f.sendCount,
  };
}
async function fixture(t, options = {}) {
  const f = await stage6Fixture(t, { runtime: "D1", ...options });
  assert.equal(f.maintenanceBoundBeforeRuntime, true);
  assert.deepEqual(f.bootstrapSnapshot, {
    state: "open",
    revision: f.maintenanceReceipt.newRevision,
    manifestHash: null,
    deploymentRevision: "stage6-synthetic",
  });
  assert.deepEqual(await f.api.maintenanceSnapshot(f.DB), f.bootstrapSnapshot);
  f.api.assertReleaseOfflineAuthority(f.DB, f.Aauthority);
  return f;
}
async function login(f, username, password) {
  const response = await f.login(username, password);
  assert.equal(
    response.response.status,
    303,
    await response.response.clone().text(),
  );
  assert.match(response.rawCookie, /^workbench-local=v2\.[a-f0-9]{64}$/);
  return response.rawCookie;
}
async function upload(f, actor) {
  const form = new FormData();
  form.set("contractVersion", contractVersion);
  form.set("operationId", uuid());
  form.set("filename", "synthetic.pdf");
  form.set("file", new Blob([textPdf()]), "synthetic.pdf");
  const staged = await json(
    await f.call(actor, "/intake/upload", { method: "POST", form }),
  );
  await f.flush();
  const status = await json(
    await f.call(actor, "/intake/status?intakeId=" + staged.intakeId),
  );
  assert.equal(status.state, "awaiting_confirmation");
  return status;
}
async function prepared(f, actor) {
  const status = await upload(f, actor);
  const input = f.confirmation(status);
  const receipt = await json(
    await f.call(actor, "/intake/confirm", { method: "POST", input }),
  );
  assert.match(status.receipt.serverSha256, /^[a-f0-9]{64}$/);
  return { status, input, receipt, original: status.receipt };
}
async function source(f, actor, materialVersionId) {
  const set = await json(
    await f.call(
      actor,
      "/materials/initial-questions?materialVersionId=" + materialVersionId,
    ),
  );
  assert.equal(set.provenance, "private_original");
  return {
    materialVersionId,
    setId: set.setId,
    setRevision: set.revision,
    questionIds: set.questions.map((q) => q.questionId),
  };
}
async function open(f, actor, selection, operationId = uuid()) {
  const input = mutation({ operationId, source: selection });
  const receipt = (
    await json(await f.call(actor, "/learning/open", { method: "POST", input }))
  ).receipt;
  return { input, receipt };
}
async function read(f, actor, sessionId) {
  const response = await f.call(
    actor,
    "/learning/session?sessionId=" + sessionId,
  );
  privateHeaders(response);
  return (await json(response)).session;
}
function answerInput(session, selection, operationId = uuid()) {
  return mutation({
    operationId,
    sessionId: session.sessionId,
    expectedRevision: session.revision,
    questionId: selection.questionIds[0],
    answer: "SYNTHETIC_SOURCE_ONLY",
  });
}
async function answer(f, actor, session, selection) {
  const input = answerInput(session, selection);
  const receipt = (
    await json(
      await f.call(actor, "/learning/answer", { method: "POST", input }),
    )
  ).receipt;
  return { input, receipt };
}
async function grade(f, actor, session) {
  const input = mutation({
    operationId: uuid(),
    sessionId: session.sessionId,
    expectedRevision: session.revision,
  });
  const receipt = (
    await json(
      await f.call(actor, "/learning/grade", { method: "POST", input }),
    )
  ).receipt;
  const current = await read(f, actor, session.sessionId);
  assert.equal(current.job.state, "complete");
  assert.equal(current.answers.at(-1).grade.verdict, "correct");
  for (const earlier of current.answers.slice(0, -1))
    assert.equal(earlier.grade, null);
  return { input, receipt, current };
}
async function lifecycle(
  f,
  actor,
  action,
  materialVersionId,
  expectedRevision,
) {
  const input = mutation({
    operationId: uuid(),
    materialVersionId,
    expectedRevision,
  });
  const receipt = await json(
    await f.call(actor, "/materials/" + action, { method: "POST", input }),
  );
  assert.equal(receipt.action, action);
  return { input, receipt };
}
async function replay(f, actor, route, input, receipt) {
  const value = await json(
    await f.call(actor, route, { method: "POST", input }),
  );
  assert.deepEqual(
    route.startsWith("/learning/") ? value.receipt : value,
    receipt,
  );
}
function syntheticGrade(payload) {
  return {
    output: {
      schemaVersion: "unnc-private-grade-v1",
      items: payload.answers.map((answer) => ({
        answerId: answer.answerId,
        questionId: answer.questionId,
        verdict: "correct",
        errorKind: "none",
        feedback: "合成标记回答正确。",
        nextPrompt: "重复合成来源中的标记。",
        sources: payload.source.questions.find(
          (q) => q.questionId === answer.questionId,
        ).sources,
      })),
    },
    usage: { inputTokens: 50, outputTokens: 50 },
  };
}

test("pre-runtime maintenance open permits real registration/login, personal material lifecycle and persisted private synthetic grading", async (t) => {
  const gate = "SYNTHETIC_STAGE6_REGISTRATION_GATE";
  const password = "SYNTHETIC_STAGE6_NEW_PASSWORD";
  const f = await fixture(t, {
    async beforeRuntime({ env, api }) {
      env.REGISTRATION_PASSWORD_HASH = await api.tokenHash(gate);
    },
  });
  const legacyBefore = await digest(f, { business: true });
  let page = await f.api.cloudRequest(
    new Request(f.origin + "/auth/register"),
    f.env,
  );
  assert.equal(page.status, 200);
  let html = await page.text();
  const email = "synthetic6@nottingham.edu.cn";
  const verifyEmail = async (action, code = "") => {
    const csrfToken = html.match(/name="csrfToken" value="([^"]+)"/)?.[1];
    assert.ok(csrfToken);
    page = await f.api.cloudRequest(
      new Request(f.origin + "/auth/registration-verification", {
        method: "POST",
        headers: {
          Cookie: page.headers.get("Set-Cookie").split(";")[0],
          Origin: f.origin,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ action, email, code, csrfToken }),
      }),
      f.env,
    );
    html = await page.text();
  };
  await verifyEmail("issue");
  const code = f.mail.findLast((message) => message.email === email)?.code;
  assert.ok(code);
  await verifyEmail("verify", code);
  const ordinaryProof = html.match(
    /name="ordinaryProof" value="([a-f0-9]{64})"/,
  )?.[1];
  assert.ok(ordinaryProof);
  const csrfToken = html.match(/name="csrfToken" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken);
  const registered = await f.api.cloudRequest(
    new Request(f.origin + "/auth/register", {
      method: "POST",
      headers: {
        Cookie: page.headers.get("Set-Cookie").split(";")[0],
        Origin: f.origin,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        username: "Maint6Demo",
        studentEmail: email,
        ordinaryProof,
        password,
        confirmPassword: password,
        registrationPassword: gate,
        csrfToken,
        returnTo: "/",
      }),
    }),
    f.env,
  );
  assert.equal(registered.status, 303, await registered.clone().text());
  const firstCookie = registered.headers
    .get("Set-Cookie")
    .match(/workbench-local=v2\.[a-f0-9]{64}/)[0];
  const registeredMe = await json(await f.call(firstCookie, "/me"));
  const ownerId = registeredMe.accountId;
  assert.match(ownerId, /^[a-f0-9-]{36}$/);
  assert.notEqual(ownerId, ALICE);
  assert.notEqual(ownerId, BOB);
  assert.equal(registeredMe.username, "Maint6Demo");
  assert.equal(registeredMe.role, "user");
  const cookie = await login(f, "MAINT6DEMO", password);
  const auth = await json(await f.call(cookie, "/auth/me"));
  assert.equal(auth.account.id, ownerId);
  assert.equal(auth.account.usernameNormalized, "maint6demo");
  assert.equal(auth.account.usernameDisplay, "Maint6Demo");
  const material = await prepared(f, cookie);
  const versionId = material.receipt.materialVersionId;
  assert.equal(material.receipt.contributor, null);
  assert.equal(material.original.accountId, ownerId);
  await replay(f, cookie, "/intake/confirm", material.input, material.receipt);
  const libraryResponse = await f.call(cookie, "/materials/mine");
  privateHeaders(libraryResponse);
  const library = await json(libraryResponse);
  assert.equal(library.materials.length, 1);
  assert.equal(library.materials[0].materialVersionId, versionId);
  assert.equal(library.materials[0].contributor, null);
  const preview = await json(
    await f.call(cookie, "/materials/preview?materialVersionId=" + versionId),
  );
  assert.equal(
    preview.personalOriginal.originalId,
    material.original.originalId,
  );
  assert.equal(
    (
      await f.call(
        cookie,
        "/materials/original?originalId=" + material.original.originalId,
      )
    ).status,
    200,
  );
  const withdrawn = await lifecycle(f, cookie, "withdraw", versionId, null);
  assert.equal(withdrawn.receipt.material.state, "withdrawn");
  assert.equal(
    (await json(await f.call(cookie, "/materials/mine"))).materials.length,
    0,
  );
  assert.equal(
    (await json(await f.call(cookie, "/materials/trash"))).materials.length,
    1,
  );
  const restored = await lifecycle(
    f,
    cookie,
    "restore",
    versionId,
    withdrawn.receipt.material.revision,
  );
  assert.equal(restored.receipt.material.state, "active");
  await replay(
    f,
    cookie,
    "/materials/restore",
    restored.input,
    restored.receipt,
  );
  const selection = await source(f, cookie, versionId);
  const opened = await open(f, cookie, selection);
  const saved = await answer(f, cookie, opened.receipt, selection);
  const graded = await grade(f, cookie, saved.receipt);
  assert.equal(graded.current.ownerId, ownerId);
  await replay(f, cookie, "/learning/grade", graded.input, graded.receipt);
  assert.equal(f.sendCount, 1);
  const history = (await json(await f.call(cookie, "/learning/history")))
    .history;
  assert.equal(history.length, 1);
  assert.equal(history[0].sessionId, opened.receipt.sessionId);
  assert.equal(
    (await f.api.maintenanceSnapshot(f.DB)).revision,
    f.bootstrapSnapshot.revision,
  );
  assert.equal(await count(f, "auth_users"), 3);
  assert.notEqual(await digest(f, { business: true }), legacyBefore);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='personal'",
      ).first()
    ).payload,
    JSON.stringify({ marker: "SYNTHETIC_LEGACY_UNCHANGED" }),
  );
});

test("pre-runtime open preserves real-cookie private-source qualification, owner-scoped idempotency and private learning isolation", async (t) => {
  const f = await fixture(t);
  const alice = await login(f, "PROVESTX", f.passwords.alice);
  const bob = await login(f, "DESTINYRR", f.passwords.bob);
  const a = await prepared(f, alice);
  const versionId = a.receipt.materialVersionId;
  for (const route of [
    "/materials/initial-questions?materialVersionId=" + versionId,
  ])
    assert.equal((await f.call(bob, route)).status, 403);
  const b = await prepared(f, bob);
  assert.notEqual(b.receipt.materialVersionId, versionId);
  assert.equal(b.receipt.contributor, null);
  assert.equal(b.original.accountId, BOB);
  assert.notEqual(b.original.originalId, a.original.originalId);
  assert.equal(
    (
      await f.call(
        bob,
        "/materials/original?originalId=" + a.original.originalId,
      )
    ).status,
    404,
  );
  for (const actor of [alice, bob])
    assert.equal(
      (
        await f.call(
          actor,
          "/materials/clean-page?materialVersionId=" + versionId + "&page=1",
        )
      ).status,
      404,
    );
  const ownOriginal = await f.call(
    bob,
    "/materials/original?originalId=" + b.original.originalId,
  );
  assert.equal(ownOriginal.status, 200);
  privateHeaders(ownOriginal, true);
  assert.ok((await ownOriginal.arrayBuffer()).byteLength > 0);
  const selection = await source(f, alice, versionId);
  const bobSelection = await source(f, bob, b.receipt.materialVersionId);
  assert.notEqual(bobSelection.materialVersionId, selection.materialVersionId);
  assert.notEqual(bobSelection.setId, selection.setId);
  assert.equal(
    (
      await f.call(bob, "/learning/open", {
        method: "POST",
        input: mutation({ operationId: uuid(), source: selection }),
      })
    ).status,
    403,
  );
  const operationId = uuid();
  const aliceOpened = await open(f, alice, selection, operationId);
  const bobOpened = await open(f, bob, bobSelection, operationId);
  assert.notEqual(aliceOpened.receipt.sessionId, bobOpened.receipt.sessionId);
  await replay(
    f,
    alice,
    "/learning/open",
    aliceOpened.input,
    aliceOpened.receipt,
  );
  await replay(f, bob, "/learning/open", bobOpened.input, bobOpened.receipt);
  const saved = await answer(f, alice, aliceOpened.receipt, selection);
  const conflict = await json(
    await f.call(alice, "/learning/answer", {
      method: "POST",
      input: { ...saved.input, answer: "different same operation" },
    }),
    409,
  );
  assert.equal(conflict.error.code, "IDEMPOTENCY_CONFLICT");
  assert.equal(
    (
      await f.call(alice, "/learning/answer", {
        method: "POST",
        input: { ...saved.input, operationId: uuid(), ownerId: BOB },
      })
    ).status,
    422,
  );
  const graded = await grade(f, alice, saved.receipt);
  assert.equal(graded.current.ownerId, ALICE);
  assert.equal(
    (
      await f.call(
        bob,
        "/learning/session?sessionId=" + aliceOpened.receipt.sessionId,
      )
    ).status,
    404,
  );
  const bobSession = await read(f, bob, bobOpened.receipt.sessionId);
  assert.equal(bobSession.ownerId, BOB);
  assert.deepEqual(bobSession.answers, []);
  assert.equal(bobSession.job, null);
  const bobHistory = (await json(await f.call(bob, "/learning/history")))
    .history;
  assert.deepEqual(
    bobHistory.map((entry) => entry.sessionId),
    [bobOpened.receipt.sessionId],
  );
  assert.equal(f.sendCount, 1);
});

test("closed sustained sessions cannot write; same valid cookie and previously blocked operation work in a fresh reopened request", async (t) => {
  const f = await fixture(t);
  const alice = await login(f, "provestx", f.passwords.alice);
  const material = await prepared(f, alice);
  const selection = await source(f, alice, material.receipt.materialVersionId);
  const opened = await open(f, alice, selection);
  const saved = await answer(f, alice, opened.receipt, selection);
  const pending = await upload(f, alice);
  const answerRequest = answerInput(saved.receipt, selection);
  const captured = await f.request(alice, "/learning/answer", {
    method: "POST",
    input: answerRequest,
  });
  const oldSession = await read(f, alice, saved.receipt.sessionId);
  await f.close();
  const before = await effects(f);
  for (const [route, input] of [
    ["/intake/confirm", f.confirmation(pending)],
    [
      "/materials/withdraw",
      mutation({
        operationId: uuid(),
        materialVersionId: material.receipt.materialVersionId,
        expectedRevision: null,
      }),
    ],
    ["/learning/answer", answerRequest],
    [
      "/learning/grade",
      mutation({
        operationId: uuid(),
        sessionId: saved.receipt.sessionId,
        expectedRevision: saved.receipt.revision,
      }),
    ],
  ]) {
    const response = await f.call(alice, route, { method: "POST", input });
    privateHeaders(response);
    assert.equal((await json(response, 503)).error, "系统维护中，请稍后重试");
    assert.equal(response.headers.get("X-Workbench-Maintenance"), "1");
    assert.equal(response.headers.get("Retry-After"), "60");
  }
  assert.equal((await json(await f.call(alice, "/auth/me"))).account.id, ALICE);
  assert.deepEqual(await effects(f), before);
  assert.equal(
    await count(f, "private_learning_operations", "WHERE operation_id=?", [
      answerRequest.operationId,
    ]),
    0,
  );
  await f.open();
  assert.deepEqual(await read(f, alice, saved.receipt.sessionId), oldSession);
  // Client construction predates close, but dispatch begins a new server epoch.
  const receipt = (await json(await f.api.cloudRequest(captured, f.env)))
    .receipt;
  assert.notEqual(receipt.revision, saved.receipt.revision);
  await replay(f, alice, "/learning/answer", answerRequest, receipt);
  assert.equal(
    await count(f, "private_learning_operations", "WHERE operation_id=?", [
      answerRequest.operationId,
    ]),
    1,
  );
  await grade(f, alice, receipt);
  assert.equal(f.sendCount, 1);
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "open");
});

test("started learning answer crosses close/reopen at real final D1 batch and rolls back; fresh same-operation request resumes", async (t) => {
  let f;
  let armed = false;
  let intercepted = false;
  let sqlFailure;
  // Model a separate maintenance request, outside the answer's async context.
  const cycle = AsyncResource.bind(async () => {
    await f.close();
    await f.open();
  });
  f = await fixture(t, {
    beforeMaintenanceBind({ DB }) {
      // Tag the raw answer receipt. Read-only batches may precede the
      // final transaction and must not consume the close/reopen injection.
      const receipts = new WeakSet();
      const rawPrepare = DB.prepare.bind(DB);
      DB.prepare = (sql) => {
        const statement = rawPrepare(sql);
        if (!sql.startsWith("INSERT INTO private_learning_operations("))
          return statement;
        return {
          bind(...values) {
            const bound = statement.bind(...values);
            if (values[1] === "save") receipts.add(bound);
            return bound;
          },
        };
      };
      const rawBatch = DB.batch;
      DB.batch = async (statements) => {
        const oldEpoch = armed && statements.some((s) => receipts.has(s));
        if (oldEpoch) {
          armed = false;
          intercepted = true;
          await cycle();
        }
        try {
          return await rawBatch(statements);
        } catch (error) {
          if (oldEpoch) sqlFailure = String(error);
          throw error;
        }
      };
    },
  });
  const alice = await login(f, "provestx", f.passwords.alice);
  const material = await prepared(f, alice);
  const selection = await source(f, alice, material.receipt.materialVersionId);
  const opened = await open(f, alice, selection);
  const input = answerInput(opened.receipt, selection);
  const before = await digest(f, { business: true });
  const firstEpoch = await f.api.maintenanceSnapshot(f.DB);
  armed = true;
  const failure = await json(
    await f.call(alice, "/learning/answer", { method: "POST", input }),
    503,
  );
  assert.equal(failure.error.code, "UNAVAILABLE");
  assert.equal(intercepted, true);
  assert.match(
    sqlFailure,
    /malformed JSON|release-maintenance-checkpoint-rejected/i,
  );
  assert.equal(await digest(f, { business: true }), before);
  assert.notEqual(
    (await f.api.maintenanceSnapshot(f.DB)).revision,
    firstEpoch.revision,
  );
  const unchanged = await read(f, alice, opened.receipt.sessionId);
  assert.equal(unchanged.revision, opened.receipt.revision);
  assert.deepEqual(unchanged.answers, []);
  assert.equal(
    await count(f, "private_learning_operations", "WHERE operation_id=?", [
      input.operationId,
    ]),
    0,
  );
  const receipt = (
    await json(
      await f.call(alice, "/learning/answer", { method: "POST", input }),
    )
  ).receipt;
  await replay(f, alice, "/learning/answer", input, receipt);
  assert.equal(
    await count(f, "private_learning_operations", "WHERE operation_id=?", [
      input.operationId,
    ]),
    1,
  );
  assert.equal(
    (await read(f, alice, opened.receipt.sessionId)).answers.length,
    1,
  );
  assert.equal(f.sendCount, 0);
});

test(
  "late synthetic grading across close/reopen cannot persist grade/mastery or resend; fresh reopened practice can grade",
  { timeout: 60000 },
  async (t) => {
    let enter;
    let release;
    let calls = 0;
    const entered = new Promise((resolve) => {
      enter = resolve;
    });
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    t.after(() => release());
    const f = await fixture(t, {
      async transport(payload) {
        calls++;
        if (calls === 1) {
          enter();
          await pending;
        }
        return syntheticGrade(payload);
      },
    });
    const alice = await login(f, "provestx", f.passwords.alice);
    const material = await prepared(f, alice);
    const selection = await source(
      f,
      alice,
      material.receipt.materialVersionId,
    );
    const opened = await open(f, alice, selection);
    const saved = await answer(f, alice, opened.receipt, selection);
    const input = mutation({
      operationId: uuid(),
      sessionId: opened.receipt.sessionId,
      expectedRevision: saved.receipt.revision,
    });
    const grading = f.call(alice, "/learning/grade", { method: "POST", input });
    await Promise.race([
      entered,
      grading.then(async (response) => {
        if (calls === 0)
          throw Error(
            "Grade never reached synthetic transport: " +
              (await response.clone().text()),
          );
      }),
    ]);
    const running = await read(f, alice, opened.receipt.sessionId);
    assert.equal(running.job.state, "running");
    const before = await digest(f, { business: true });
    await f.close();
    await f.open();
    release();
    assert.equal(
      (await json(await grading, 503)).error.code,
      "GRADE_UNCERTAIN",
    );
    assert.equal(await digest(f, { business: true }), before);
    const historical = await read(f, alice, opened.receipt.sessionId);
    assert.equal(historical.revision, running.revision);
    assert.equal(historical.job.state, "running");
    assert.equal(historical.answers[0].grade, null);
    assert.equal(historical.answers[0].text, "SYNTHETIC_SOURCE_ONLY");
    assert.equal(await count(f, "private_learning_mastery"), 0);
    assert.equal(
      await count(
        f,
        "private_learning_operations",
        "WHERE session_id=? AND route IN ('grade.validated','grade.complete')",
        [opened.receipt.sessionId],
      ),
      0,
    );
    await json(
      await f.call(alice, "/learning/grade", { method: "POST", input }),
    );
    assert.equal(f.sendCount, 1);
    assert.equal(
      (await read(f, alice, opened.receipt.sessionId)).answers[0].grade,
      null,
    );
    const fresh = await open(f, alice, selection);
    const freshSaved = await answer(f, alice, fresh.receipt, selection);
    const freshGrade = await grade(f, alice, freshSaved.receipt);
    assert.equal(freshGrade.current.ownerId, ALICE);
    assert.equal(f.sendCount, 2);
  },
);
