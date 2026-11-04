// Public handler + authenticated account/material/private-learning assembly.
// Disposable actual D1, static synthetic source/model; no production or AI IO.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stage3Fixture,
  ALICE,
  BOB,
} from "./fixtures/stage3-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const contractVersion = "unnc-stage2-v1";
test("real model-status response remains accepted by the client mode parser", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {readStage2Access,readStage2ModelMode} from "./hooks/use-stage2-access.ts";',
  });
  for (const enabled of [false, true]) {
    const parser = {
      async fetch() {
        throw Error("not invoked");
      },
    };
    const f = await stage3Fixture(t, {
      runtime: "SQLite",
      modelMode: "synthetic",
      api,
      ...(enabled
        ? {
            moduleOptions: {
              largeUploads: true,
              largeUploadBucket: {},
              largePdfParser: parser,
              largeOfficeParser: parser,
              largeImageParser: parser,
            },
          }
        : {}),
    });
    const access = await api.readStage2Access(
      await f.call(ALICE, "/me"),
      ALICE,
    );
    const status = await f.call(ALICE, "/model-status");
    assert.deepEqual((await status.clone().json()).largeUploadFormats, {
      pdf: enabled,
      office: enabled,
      image: enabled,
    });
    assert.equal(await api.readStage2ModelMode(status, access), "synthetic");
    assert.equal(f.sendCount, 0);
  }
});
test("model status comes from the authenticated runtime and binds its owner", async (t) => {
  const f = await stage3Fixture(t, { runtime: "D1", modelMode: "synthetic" });
  for (const account of [ALICE, BOB]) {
    const response = await f.call(account, "/model-status");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Stage2-Model-Mode"), "synthetic");
    const body = await response.json();
    assert.equal(body.accountId, account);
    assert.equal(typeof body.grantRevision, "string");
    assert.equal(body.contractVersion, contractVersion);
  }
  assert.equal((await f.call(undefined, "/model-status")).status, 401);
  assert.equal((await f.call(ALICE, "/model-status?other=1")).status, 422);
  assert.equal(
    (await f.call(ALICE, "/model-status", { method: "POST" })).status,
    404,
  );
});
const mutation = (input) => ({ contractVersion, ...input });
const operationId = () => crypto.randomUUID();
async function json(response, status = 200) {
  const body = await response.text();
  assert.equal(response.status, status, body);
  return JSON.parse(body);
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
async function prepared(f, actor = ALICE) {
  const status = await f.upload(actor);
  const receipt = await json(
    await f.call(actor, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(status),
    }),
  );
  const set = await json(
    await f.call(
      actor,
      "/materials/initial-questions?materialVersionId=" +
        receipt.materialVersionId,
    ),
  );
  assert.equal(set.provenance, "private_original");
  const source = {
    materialVersionId: receipt.materialVersionId,
    setId: set.setId,
    setRevision: set.revision,
    questionIds: set.questions.map((q) => q.questionId),
  };
  return { receipt, set, source, original: status.receipt };
}
async function open(f, source, actor = ALICE) {
  const input = mutation({ operationId: operationId(), source });
  const envelope = await json(
    await f.call(actor, "/learning/open", { method: "POST", input }),
  );
  assert.equal(envelope.contractVersion, contractVersion);
  return { input, receipt: envelope.receipt };
}
async function read(f, sessionId, actor = ALICE) {
  const response = await f.call(
    actor,
    "/learning/session?sessionId=" + sessionId,
  );
  privateHeaders(response);
  const envelope = await json(response);
  assert.equal(envelope.contractVersion, contractVersion);
  return envelope.session;
}
async function answer(f, opened, source, text = "SYNTHETIC_SOURCE_ONLY") {
  const input = mutation({
    operationId: operationId(),
    sessionId: opened.sessionId,
    expectedRevision: opened.revision,
    questionId: source.questionIds[0],
    answer: text,
  });
  const envelope = await json(
    await f.call(ALICE, "/learning/answer", { method: "POST", input }),
  );
  return { input, receipt: envelope.receipt };
}
const gradeInput = (session) =>
  mutation({
    operationId: operationId(),
    sessionId: session.sessionId,
    expectedRevision: session.revision,
  });
async function count(f, table) {
  return (await f.DB.prepare("SELECT COUNT(*) AS n FROM " + table).first()).n;
}
async function legacy(f) {
  return (
    await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id='personal'",
    ).first()
  ).payload;
}

test("actual D1 identity/display and exact upload entitlement preserve owner-isolated originals and question sources", async (t) => {
  const f = await stage3Fixture(t, {
    moduleOptions: { materialLifecycle: {} },
    async beforeRuntime({ DB }) {
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await DB.prepare(sql).run();
    },
  });
  for (const [actor, login, display] of [
    [ALICE, "provestx", "Provestx"],
    [BOB, "destinyrr", "⁺destinyRR₊"],
  ]) {
    const auth = await json(await f.call(actor, "/auth/me"));
    const response = await f.call(actor, "/me");
    privateHeaders(response);
    const me = await json(response);
    assert.equal(auth.account.id, actor);
    assert.equal(auth.account.usernameNormalized, login);
    assert.equal(auth.account.usernameDisplay, display);
    assert.equal(auth.account.username, display);
    assert.equal(me.accountId, actor);
    assert.equal(me.dataOwner, actor);
    assert.equal(me.username, display);
    assert.ok(me.capabilities.includes("own:learning:write"));
  }
  const { receipt, set, original } = await prepared(f);
  const versionId = receipt.materialVersionId;
  const aliceLibraryResponse = await f.call(ALICE, "/materials/mine");
  privateHeaders(aliceLibraryResponse);
  const aliceLibrary = await json(aliceLibraryResponse);
  assert.equal(aliceLibrary.contractVersion, contractVersion);
  assert.equal(aliceLibrary.materials.length, 1);
  assert.equal(aliceLibrary.materials[0].materialVersionId, versionId);
  assert.equal(aliceLibrary.materials[0].filename, "synthetic.pdf");
  assert.equal(aliceLibrary.materials[0].contributor, null);
  const bobEmptyLibraryResponse = await f.call(BOB, "/materials/mine");
  privateHeaders(bobEmptyLibraryResponse);
  assert.deepEqual((await json(bobEmptyLibraryResponse)).materials, []);
  assert.equal(
    (await f.call(BOB, "/materials/mine?ownerId=" + ALICE)).status,
    422,
  );
  const preview = await json(
    await f.call(ALICE, "/materials/preview?materialVersionId=" + versionId),
  );
  assert.equal(preview.personalOriginal.originalId, original.originalId);
  assert.equal(preview.personalOriginal.receiptId, receipt.uploadReceiptId);
  for (const path of [
    `/materials/initial-questions?materialVersionId=${versionId}`,
  ])
    assert.equal((await f.call(BOB, path)).status, 403);
  const bobPreview = await json(
    await f.call(BOB, "/materials/preview?materialVersionId=" + versionId),
  );
  assert.equal(bobPreview.personalOriginal, null);
  const bob = await prepared(f, BOB);
  assert.notEqual(bob.receipt.materialVersionId, versionId);
  assert.notEqual(bob.original.originalId, original.originalId);
  assert.notEqual(bob.set.setId, set.setId);
  assert.notEqual(bob.set.revision, set.revision);
  assert.notDeepEqual(
    bob.set.questions.map((q) => q.questionId),
    set.questions.map((q) => q.questionId),
  );
  assert.deepEqual(
    bob.set.questions.map(({ questionId, ...question }) => {
      void questionId;
      return question;
    }),
    set.questions.map(({ questionId, ...question }) => {
      void questionId;
      return question;
    }),
  );
  const bobLibraryResponse = await f.call(BOB, "/materials/mine");
  privateHeaders(bobLibraryResponse);
  const bobLibrary = await json(bobLibraryResponse);
  assert.equal(bobLibrary.materials.length, 1);
  assert.equal(
    bobLibrary.materials[0].materialVersionId,
    bob.receipt.materialVersionId,
  );
  assert.equal(bobLibrary.materials[0].filename, "synthetic.pdf");
  assert.equal(bobLibrary.materials[0].contributor, null);
  const ownBob = await json(
    await f.call(
      BOB,
      "/materials/preview?materialVersionId=" + bob.receipt.materialVersionId,
    ),
  );
  assert.equal(ownBob.personalOriginal.originalId, bob.original.originalId);
  const deniedOriginal = await f.call(
    BOB,
    "/materials/original?originalId=" + original.originalId,
  );
  assert.equal(deniedOriginal.status, 404);
  assert.equal(
    (
      await f.call(
        BOB,
        "/materials/original?originalId=" + bob.original.originalId,
      )
    ).status,
    200,
  );
  for (const actor of [ALICE, BOB])
    assert.equal(
      (
        await f.call(
          actor,
          `/materials/clean-page?materialVersionId=${versionId}&page=1`,
        )
      ).status,
      404,
    );
  const ownOriginal = await f.call(
    BOB,
    `/materials/original?originalId=${bob.original.originalId}`,
  );
  privateHeaders(ownOriginal, true);
  assert.equal(ownOriginal.status, 200);
  assert.ok((await ownOriginal.arrayBuffer()).byteLength > 0);
});

test("actual D1 private learning persists answer, grade, history with historical idempotency and UUID isolation", async (t) => {
  const f = await stage3Fixture(t);
  const baseline = await legacy(f);
  const { source } = await prepared(f);
  const opened = await open(f, source);
  assert.equal(opened.receipt.status, "saved");
  const saved = await answer(f, opened.receipt, source);
  const before = await read(f, opened.receipt.sessionId);
  assert.equal(before.ownerId, ALICE);
  assert.equal(before.answers[0].text, saved.input.answer);
  const grade = gradeInput(before);
  const graded = await json(
    await f.call(ALICE, "/learning/grade", { method: "POST", input: grade }),
  );
  const session = await read(f, opened.receipt.sessionId);
  assert.equal(session.job.state, "complete");
  assert.equal(session.answers[0].grade.verdict, "correct");
  assert.notEqual(graded.receipt.revision, session.revision);
  assert.equal(f.sendCount, 1);
  for (const [path, input, receipt] of [
    ["/learning/open", opened.input, opened.receipt],
    ["/learning/answer", saved.input, saved.receipt],
    ["/learning/grade", grade, graded.receipt],
  ])
    assert.deepEqual(
      (await json(await f.call(ALICE, path, { method: "POST", input })))
        .receipt,
      receipt,
    );
  assert.equal(f.sendCount, 1);
  const conflict = await json(
    await f.call(ALICE, "/learning/answer", {
      method: "POST",
      input: { ...saved.input, answer: "different same operation" },
    }),
    409,
  );
  assert.equal(conflict.error.code, "IDEMPOTENCY_CONFLICT");
  const stale = await json(
    await f.call(ALICE, "/learning/answer", {
      method: "POST",
      input: { ...saved.input, operationId: operationId() },
    }),
    409,
  );
  assert.equal(stale.error.code, "REVISION_CONFLICT");
  const history = await json(await f.call(ALICE, "/learning/history?limit=10"));
  assert.equal(history.history.length, 1);
  assert.equal(history.history[0].sessionId, session.sessionId);
  assert.equal(
    (await f.call(BOB, "/learning/session?sessionId=" + session.sessionId))
      .status,
    404,
  );
  assert.deepEqual(
    (await json(await f.call(BOB, "/learning/history"))).history,
    [],
  );
  const bobMaterial = await prepared(f, BOB);
  assert.notEqual(
    bobMaterial.source.materialVersionId,
    source.materialVersionId,
  );
  assert.notEqual(bobMaterial.source.setId, source.setId);
  assert.equal(
    (
      await f.call(BOB, "/learning/open", {
        method: "POST",
        input: mutation({ operationId: operationId(), source }),
      })
    ).status,
    403,
  );
  const bobOpened = await open(f, bobMaterial.source, BOB);
  const bobSession = await read(f, bobOpened.receipt.sessionId, BOB);
  assert.equal(bobSession.ownerId, BOB);
  assert.deepEqual(bobSession.answers, []);
  assert.equal(bobSession.job, null);
  for (const key of ["owner", "ownerId", "username", "role", "grade"])
    assert.equal(
      (
        await f.call(ALICE, "/learning/answer", {
          method: "POST",
          input: { ...saved.input, operationId: operationId(), [key]: "admin" },
        })
      ).status,
      422,
    );
  assert.equal(await legacy(f), baseline);
  assert.equal(await count(f, "private_learning_model_calls"), 1);
  const call = await f.DB.prepare(
    "SELECT owner_id,session_id,state,payload FROM private_learning_model_calls",
  ).first();
  const record = JSON.parse(call.payload);
  assert.equal(call.owner_id, ALICE);
  assert.equal(call.session_id, session.sessionId);
  assert.equal(call.state, "complete");
  assert.deepEqual(record.start.resource, {
    kind: "learning_session",
    id: session.sessionId,
  });
  assert.equal(record.start.approvalId, "platform-ai-budget");
  assert.equal(record.result.billing, "reported");
  assert.equal(await count(f, "material_intakes"), 2);
});

test("learning HTTP boundary rejects CSRF/origin, extra query and bounded bodies before writes", async (t) => {
  const f = await stage3Fixture(t);
  const { source } = await prepared(f);
  const input = mutation({ operationId: operationId(), source });
  for (const headers of [
    { "X-Workbench-CSRF": "wrong" },
    { Origin: "https://example.invalid" },
  ])
    assert.equal(
      (
        await f.call(ALICE, "/learning/open", {
          method: "POST",
          input,
          headers,
        })
      ).status,
      403,
    );
  assert.equal(
    (
      await f.call(ALICE, "/learning/open?ownerId=" + BOB, {
        method: "POST",
        input,
      })
    ).status,
    422,
  );
  assert.equal(
    (await f.call(ALICE, "/learning/history?ownerId=" + BOB)).status,
    422,
  );
  const valid = await f.request(ALICE, "/learning/open", {
    method: "POST",
    input,
  });
  const tooLong = new Request(valid.url, {
    method: "POST",
    headers: valid.headers,
    body: JSON.stringify({ ...input, padding: "x".repeat(64 * 1024) }),
  });
  assert.equal((await f.api.cloudRequest(tooLong, f.env)).status, 413);
  assert.equal(await count(f, "private_learning_sessions"), 0);
  assert.equal(await count(f, "private_learning_operations"), 0);
  assert.equal(f.sendCount, 0);
});

for (const race of [
  "exact-session",
  "receipt",
  "private-source-content",
  "question-completion-revoked",
])
  test(`actual D1 same-batch fence rolls back learning open after last-moment ${race} revocation`, async (t) => {
    const f = await stage3Fixture(t);
    const { source } = await prepared(f);
    // A second valid session for the same UUID must not authorize the original
    // authenticated request after its exact signed session is revoked.
    const otherToken = "v2." + "4".repeat(64);
    await f.run(
      "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
      await f.api.tokenHash(otherToken),
      ALICE,
      Date.now(),
      Date.now(),
      Date.now() + 3600000,
    );
    const batch = f.DB.batch;
    let raced = false;
    f.DB.batch = async (statements) => {
      assert.equal(raced, false);
      raced = true;
      if (race === "exact-session")
        await f.run(
          "DELETE FROM auth_sessions WHERE token_hash=?",
          await f.api.tokenHash(f.tokens.get(ALICE)),
        );
      else if (race === "receipt")
        await f.run(
          "UPDATE material_upload_receipts SET revoked_at=? WHERE owner_id=? AND version_id=?",
          new Date().toISOString(),
          ALICE,
          source.materialVersionId,
        );
      else if (race === "private-source-content")
        await f.run(
          "UPDATE material_intakes SET payload=json_set(payload,'$.pages[0].text',?) WHERE owner_id=? AND intake_id=(SELECT intake_id FROM material_upload_receipts WHERE owner_id=? AND version_id=?)",
          "Changed persisted private source",
          ALICE,
          ALICE,
          source.materialVersionId,
        );
      else
        await f.run(
          "DELETE FROM material_intake_operations WHERE actor_id=? AND intake_id=(SELECT intake_id FROM material_upload_receipts WHERE owner_id=? AND version_id=?) AND route='/intake/draft' AND state='complete'",
          ALICE,
          ALICE,
          source.materialVersionId,
        );
      return batch(statements);
    };
    const response = await f.call(ALICE, "/learning/open", {
      method: "POST",
      input: mutation({ operationId: operationId(), source }),
    });
    assert.equal(raced, true);
    assert.equal(response.status, 503, await response.clone().text());
    assert.equal(await count(f, "private_learning_sessions"), 0);
    assert.equal(await count(f, "private_learning_operations"), 0);
    assert.equal(await count(f, "private_learning_mastery"), 0);
    assert.equal(await count(f, "private_learning_model_calls"), 0);
    assert.equal(f.sendCount, 0);
    if (race === "exact-session")
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id=?",
          )
            .bind(ALICE)
            .first()
        ).n,
        1,
      );
  });

test("disabled synthetic grading retains private answer persistence and cannot reserve or send", async (t) => {
  const f = await stage3Fixture(t, { modelMode: "disabled" });
  const { source } = await prepared(f);
  const opened = await open(f, source);
  await answer(f, opened.receipt, source);
  const before = await read(f, opened.receipt.sessionId);
  const failure = await json(
    await f.call(ALICE, "/learning/grade", {
      method: "POST",
      input: gradeInput(before),
    }),
    503,
  );
  assert.equal(failure.error.code, "MODEL_DISABLED");
  assert.deepEqual(await read(f, before.sessionId), before);
  assert.equal(f.sendCount, 0);
  assert.equal(await count(f, "private_learning_model_calls"), 0);
});

test("actual shared budget persists unknown learning delivery and HTTP retries never resend", async (t) => {
  const f = await stage3Fixture(t, {
    async transport() {
      throw new Error("SYNTHETIC_RESPONSE_LOST");
    },
  });
  const { source } = await prepared(f);
  const opened = await open(f, source);
  await answer(f, opened.receipt, source);
  const grade = gradeInput(await read(f, opened.receipt.sessionId));
  const failure = await json(
    await f.call(ALICE, "/learning/grade", { method: "POST", input: grade }),
    503,
  );
  assert.equal(failure.error.code, "GRADE_UNCERTAIN");
  const unknown = await read(f, opened.receipt.sessionId);
  assert.equal(unknown.job.state, "unknown");
  assert.equal(unknown.job.delivery, "possibly_sent");
  assert.equal(unknown.answers[0].grade, null);
  assert.equal(f.sendCount, 1);
  await json(
    await f.call(ALICE, "/learning/grade", { method: "POST", input: grade }),
  );
  assert.equal(f.sendCount, 1);
  const newAttempt = await json(
    await f.call(ALICE, "/learning/grade", {
      method: "POST",
      input: gradeInput(unknown),
    }),
    409,
  );
  assert.equal(newAttempt.error.code, "GRADE_UNCERTAIN");
  const call = await f.DB.prepare(
    "SELECT state,payload FROM private_learning_model_calls",
  ).first();
  assert.equal(call.state, "unknown");
  assert.equal(JSON.parse(call.payload).result.billing, "unknown");
  const pool = await f.DB.prepare(
    "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
  ).first();
  assert.equal(JSON.parse(pool.payload).reservations[0].state, "unknown");
  assert.equal(await count(f, "private_learning_mastery"), 0);
});

test(
  "cancel while synthetic grading is in flight prevents late grade publication",
  { timeout: 30000 },
  async (t) => {
    let entered;
    let release;
    let reachedTransport = false;
    const sent = new Promise((resolve) => (entered = resolve));
    const pending = new Promise((resolve) => (release = resolve));
    t.after(() => release());
    const f = await stage3Fixture(t, {
      async transport(payload) {
        reachedTransport = true;
        entered();
        await pending;
        return {
          output: {
            schemaVersion: "unnc-private-grade-v1",
            items: payload.answers.map((a) => ({
              answerId: a.answerId,
              questionId: a.questionId,
              verdict: "correct",
              errorKind: "none",
              feedback: "合成延迟评分。",
              nextPrompt: "重复合成来源中的标记。",
              sources: payload.source.questions.find(
                (q) => q.questionId === a.questionId,
              ).sources,
            })),
          },
          usage: { inputTokens: 50, outputTokens: 50 },
        };
      },
    });
    const { source } = await prepared(f);
    const opened = await open(f, source);
    await answer(f, opened.receipt, source);
    const grading = f.call(ALICE, "/learning/grade", {
      method: "POST",
      input: gradeInput(await read(f, opened.receipt.sessionId)),
    });
    await Promise.race([
      sent,
      grading.then(async (response) => {
        if (!reachedTransport)
          throw new Error(
            "Grade never reached synthetic send: " +
              (await response.clone().text()),
          );
      }),
    ]);
    const running = await read(f, opened.receipt.sessionId);
    assert.equal(running.job.state, "running");
    await json(
      await f.call(ALICE, "/learning/cancel", {
        method: "POST",
        input: gradeInput(running),
      }),
    );
    release();
    const late = await grading;
    assert.equal((await json(late, 503)).error.code, "UNAVAILABLE");
    const cancelled = await read(f, opened.receipt.sessionId);
    assert.equal(cancelled.job.state, "cancelled");
    assert.equal(cancelled.answers[0].grade, null);
    assert.equal(f.sendCount, 1);
    assert.equal(await count(f, "private_learning_mastery"), 0);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) AS n FROM private_learning_operations WHERE route='grade.complete'",
        ).first()
      ).n,
      0,
    );
  },
);
