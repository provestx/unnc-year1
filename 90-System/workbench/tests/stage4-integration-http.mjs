// Actual HTTP + disposable D1. Synthetic passwords, source and delayed model;
// no production accounts, external model calls or physical deletion.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stage4Fixture,
  ALICE,
  BOB,
} from "./fixtures/stage4-runtime-fixture.mjs";

const contractVersion = "unnc-stage2-v1";
const uuid = () => crypto.randomUUID();
const mutation = (input) => ({ contractVersion, ...input });
async function json(response, status = 200) {
  const body = await response.text();
  assert.equal(response.status, status, body);
  return JSON.parse(body);
}
function privateHeaders(response) {
  assert.match(response.headers.get("Cache-Control"), /private/);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  assert.match(response.headers.get("Vary"), /Cookie/i);
}
async function prepared(f, actor = ALICE) {
  const status = await f.upload(actor);
  const confirmation = f.confirmation(status);
  const receipt = await json(
    await f.call(actor, "/intake/confirm", {
      method: "POST",
      input: confirmation,
    }),
  );
  const set = await json(
    await f.call(
      actor,
      "/materials/initial-questions?materialVersionId=" +
        receipt.materialVersionId,
    ),
  );
  return {
    confirmation,
    receipt,
    original: status.receipt,
    source: {
      materialVersionId: receipt.materialVersionId,
      setId: set.setId,
      setRevision: set.revision,
      questionIds: set.questions.map((q) => q.questionId),
    },
  };
}
async function lifecycle(f, actor, versionId) {
  const response = await f.call(
    actor,
    "/materials/lifecycle?materialVersionId=" + versionId,
  );
  privateHeaders(response);
  const envelope = await json(response);
  assert.equal(envelope.contractVersion, contractVersion);
  return envelope.lifecycle;
}
async function change(
  f,
  actor,
  action,
  versionId,
  expectedRevision = null,
  operationId = uuid(),
) {
  const input = mutation({
    operationId,
    materialVersionId: versionId,
    expectedRevision,
  });
  const receipt = await json(
    await f.call(actor, "/materials/" + action, { method: "POST", input }),
  );
  assert.equal(receipt.contractVersion, contractVersion);
  assert.equal(receipt.action, action);
  assert.equal(receipt.operationId, operationId);
  assert.match(receipt.requestHash, /^[a-f0-9]{64}$/);
  return { input, receipt };
}
async function count(f, table) {
  return (await f.DB.prepare("SELECT COUNT(*) AS n FROM " + table).first()).n;
}
async function ownReceipts(f, versionId) {
  return (
    await f.DB.prepare(
      "SELECT receipt_id,revoked_at,payload FROM material_upload_receipts WHERE owner_id=? AND version_id=? ORDER BY receipt_id",
    )
      .bind(ALICE, versionId)
      .all()
  ).results;
}
async function logged(f, username, password) {
  const login = await f.login(username, password);
  assert.equal(login.response.status, 303, await login.response.clone().text());
  assert.match(login.rawCookie, /workbench-local=v2\.[a-f0-9]{64}/);
  return login.rawCookie;
}

test("real password login enrolls only provest alias as non-UUID legacy owner and preserves ordinary account identity", async (t) => {
  const f = await stage4Fixture(t);
  const owner = await logged(f, "ProVest", f.passwords.owner);
  const response = await f.call(owner, "/me");
  privateHeaders(response);
  const me = await json(response);
  assert.equal(me.kind, "legacy_admin");
  assert.equal(me.accountId, null);
  assert.equal(me.dataOwner, "legacy:admin");
  assert.equal(me.username, "Provest");
  assert.equal(me.role, "platform_owner");
  assert.deepEqual([...me.capabilities].sort(), [
    "business:body:read",
    "business:manage",
    "platform:admins:assign",
  ]);
  assert.match(me.grantRevision, /^lo:/);
  const auth = await json(await f.call(owner, "/auth/me"));
  assert.equal(auth.account.id, "legacy:admin");
  assert.equal(auth.account.usernameDisplay, "Provest");
  assert.equal(auth.account.usernameNormalized, "provest");
  for (const route of [
    "/courses",
    "/materials/mine",
    "/materials/trash",
    "/learning/history",
  ])
    assert.equal((await f.call(owner, route)).status, 403);
  const unbound = await logged(f, "admin", f.passwords.owner);
  assert.equal((await f.call(unbound, "/me")).status, 403);
  const wrong = await f.login("provest", f.passwords.alice);
  assert.equal(wrong.response.status, 401);
  const alice = await logged(f, "PROVESTX", f.passwords.alice);
  const regular = await json(await f.call(alice, "/me"));
  assert.equal(regular.kind, "account");
  assert.equal(regular.accountId, ALICE);
  assert.equal(regular.dataOwner, ALICE);
  assert.equal(regular.username, "Provestx");
  assert.equal(regular.role, "user");
  assert.equal(regular.capabilities.includes("platform:admins:assign"), false);
  const bob = await json(await f.call(BOB, "/me"));
  assert.equal(bob.accountId, BOB);
  assert.equal(bob.username, "⁺destinyRR₊");
  assert.equal(await count(f, "auth_users"), 2);
  assert.equal(await count(f, "platform_owner"), 0);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM auth_sessions WHERE role='admin' AND user_id IS NOT NULL",
      ).first()
    ).n,
    0,
  );
});

test("legacy owner assignments use trusted target UUID and original body reads require durable dedicated audit", async (t) => {
  const f = await stage4Fixture(t);
  const { original } = await prepared(f);
  const owner = await logged(f, "provest", f.passwords.owner);
  const target = (
    await json(await f.call(owner, "/admins/target?username=DESTINYRR"))
  ).target;
  assert.equal(target.accountId, BOB);
  assert.equal(target.username, "⁺destinyRR₊");
  const assignment = mutation({
    operationId: uuid(),
    expectedRevision: target.grantRevision,
    targetAccountId: target.accountId,
    administrator: true,
  });
  assert.equal(
    (
      await f.call(ALICE, "/admins/assign", {
        method: "POST",
        input: assignment,
      })
    ).status,
    403,
  );
  const granted = await json(
    await f.call(owner, "/admins/assign", {
      method: "POST",
      input: assignment,
    }),
  );
  assert.equal(granted.targetAccountId, BOB);
  assert.equal(granted.administrator, true);
  assert.deepEqual(
    await json(
      await f.call(owner, "/admins/assign", {
        method: "POST",
        input: assignment,
      }),
    ),
    granted,
  );
  assert.equal(
    (
      await f.call(owner, "/admins/assign", {
        method: "POST",
        input: { ...assignment, administrator: false },
      })
    ).status,
    409,
  );
  const bob = await json(await f.call(BOB, "/me"));
  assert.equal(bob.role, "administrator");
  assert.equal(bob.capabilities.includes("platform:admins:assign"), false);
  assert.equal(
    (await f.call(BOB, "/admins/assign", { method: "POST", input: assignment }))
      .status,
    403,
  );
  const input = mutation({
    kind: "material_original",
    resourceId: original.originalId,
    page: null,
    purpose: "support",
  });
  assert.equal(
    (await f.call(ALICE, "/admin/body", { method: "POST", input })).status,
    403,
  );
  const body = await f.call(owner, "/admin/body", { method: "POST", input });
  assert.equal(body.status, 200);
  privateHeaders(body);
  assert.equal(body.headers.get("X-Content-Type-Options"), "nosniff");
  assert.match(body.headers.get("Content-Security-Policy"), /sandbox/);
  const auditRef = body.headers.get("X-Admin-Audit-Reference");
  assert.match(auditRef, /^[a-f0-9-]{36}$/);
  assert.ok((await body.arrayBuffer()).byteLength > 0);
  const audit = await f.DB.prepare(
    "SELECT actor_subject,target_owner,target_kind,target_id,purpose,phase FROM legacy_owner_audit WHERE event_id=?",
  )
    .bind(auditRef)
    .first();
  assert.equal(audit.actor_subject, "legacy:admin");
  assert.equal(audit.target_owner, ALICE);
  assert.equal(audit.target_kind, "material_original");
  assert.equal(audit.target_id, original.originalId);
  assert.equal(audit.purpose, "support");
  assert.equal(audit.phase, "approved");
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM legacy_owner_audit WHERE actor_subject='legacy:admin' AND target_id=? AND phase='succeeded'",
      )
        .bind(original.originalId)
        .first()
    ).n,
    1,
  );
  await f.run(
    "CREATE TRIGGER stage4_drop_body_audit BEFORE INSERT ON legacy_owner_audit WHEN NEW.phase='approved' BEGIN SELECT RAISE(IGNORE); END",
  );
  const denied = await f.call(owner, "/admin/body", { method: "POST", input });
  assert.equal(denied.status, 503);
  assert.equal((await denied.json()).error.code, "UNAVAILABLE");
});

test("withdrawal and restoration affect only the exact personal upload while identical sources remain isolated", async (t) => {
  const f = await stage4Fixture(t);
  const first = await prepared(f),
    second = await prepared(f),
    independent = await prepared(f),
    other = await prepared(f, BOB);
  const versionId = first.receipt.materialVersionId;
  assert.equal(
    new Set(
      [first, second, independent, other].map(
        (x) => x.receipt.materialVersionId,
      ),
    ).size,
    4,
  );
  const revokedAt = new Date().toISOString();
  await f.run(
    "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE receipt_id=?",
    revokedAt,
    revokedAt,
    independent.receipt.uploadReceiptId,
  );
  const before = await lifecycle(f, ALICE, versionId);
  assert.equal(before.revision, null);
  assert.deepEqual(before.receiptIds, [first.receipt.uploadReceiptId]);
  const storageBefore = [...f.objects];
  const withdrawn = await change(f, ALICE, "withdraw", versionId);
  const tombstone = withdrawn.receipt.material;
  assert.equal(tombstone.state, "withdrawn");
  assert.deepEqual(tombstone.receiptIds, [first.receipt.uploadReceiptId]);
  assert.equal("otherActiveReferences" in tombstone, false);
  assert.equal("sharedMaterial" in tombstone, false);
  assert.equal(tombstone.canRestore, true);
  assert.equal(
    Date.parse(tombstone.retentionUntil) - Date.parse(tombstone.withdrawnAt),
    30 * 86400000,
  );
  const mine = await f.call(ALICE, "/materials/mine");
  privateHeaders(mine);
  assert.deepEqual(
    (await json(mine)).materials.map((x) => x.materialVersionId),
    [second.receipt.materialVersionId],
  );
  const trash = await f.call(ALICE, "/materials/trash");
  privateHeaders(trash);
  assert.deepEqual((await json(trash)).materials, [
    { ...tombstone, displayName: "synthetic.pdf" },
  ]);
  assert.deepEqual(
    (await json(await f.call(BOB, "/materials/trash"))).materials,
    [],
  );
  assert.equal(
    (
      await f.call(
        ALICE,
        "/materials/original?originalId=" + first.original.originalId,
      )
    ).status,
    404,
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
      "Retired shared-clean routes stay unavailable",
    );
  assert.equal(
    (
      await f.call(
        BOB,
        "/materials/original?originalId=" + other.original.originalId,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await f.call(
        BOB,
        "/materials/original?originalId=" + first.original.originalId,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await f.call(
        BOB,
        "/materials/initial-questions?materialVersionId=" +
          other.receipt.materialVersionId,
      )
    ).status,
    200,
  );
  assert.equal(
    (await ownReceipts(f, versionId)).every((r) => r.revoked_at !== null),
    true,
  );
  assert.equal(
    (await ownReceipts(f, second.receipt.materialVersionId))[0].revoked_at,
    null,
  );
  assert.equal(
    (await ownReceipts(f, independent.receipt.materialVersionId))[0].revoked_at,
    revokedAt,
  );
  const restored = await change(
    f,
    ALICE,
    "restore",
    versionId,
    tombstone.revision,
  );
  assert.equal(restored.receipt.material.state, "active");
  assert.equal(
    (await ownReceipts(f, versionId)).filter((r) => r.revoked_at === null)
      .length,
    1,
  );
  assert.equal((await lifecycle(f, ALICE, versionId)).state, "active");
  assert.equal(
    (await ownReceipts(f, independent.receipt.materialVersionId))[0].revoked_at,
    revokedAt,
  );
  assert.equal(
    (
      await f.call(
        ALICE,
        "/materials/original?originalId=" + first.original.originalId,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await f.call(
        ALICE,
        "/materials/original?originalId=" + independent.original.originalId,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await f.call(
        ALICE,
        "/materials/original?originalId=" + second.original.originalId,
      )
    ).status,
    200,
  );
  assert.deepEqual(
    (await json(await f.call(ALICE, "/materials/trash"))).materials,
    [],
  );
  const historical = await json(
    await f.call(ALICE, "/materials/withdraw", {
      method: "POST",
      input: withdrawn.input,
    }),
  );
  assert.deepEqual(historical, withdrawn.receipt);
  assert.equal((await lifecycle(f, ALICE, versionId)).state, "active");
  assert.equal(
    (
      await f.call(ALICE, "/materials/withdraw", {
        method: "POST",
        input: {
          ...withdrawn.input,
          expectedRevision: restored.receipt.material.revision,
        },
      })
    ).status,
    409,
  );
  assert.deepEqual([...f.objects], storageBefore);
});

test("sole-owner trash retains private bytes and denies restore at the exact thirty-day boundary", async (t) => {
  const f = await stage4Fixture(t);
  const material = await prepared(f);
  const storageBefore = [...f.objects];
  const { receipt } = await change(
    f,
    ALICE,
    "withdraw",
    material.receipt.materialVersionId,
  );
  // Current private lifecycle DTOs do not disclose shared-reference metadata.
  assert.equal("sharedMaterial" in receipt.material, false);
  assert.equal("otherActiveReferences" in receipt.material, false);
  assert.equal(receipt.material.permanentCleanupRequiresConfirmation, true);
  f.lifecycleClock(receipt.material.retentionUntil);
  const expired = await lifecycle(f, ALICE, material.receipt.materialVersionId);
  assert.equal(expired.canRestore, false);
  const input = mutation({
    operationId: uuid(),
    materialVersionId: material.receipt.materialVersionId,
    expectedRevision: expired.revision,
  });
  const failure = await json(
    await f.call(ALICE, "/materials/restore", { method: "POST", input }),
    410,
  );
  assert.equal(failure.error.code, "RECLAIMED");
  assert.equal(await count(f, "material_lifecycle_operations"), 1);
  assert.equal(
    (await ownReceipts(f, material.receipt.materialVersionId))[0].revoked_at,
    receipt.material.withdrawnAt,
  );
  assert.deepEqual([...f.objects], storageBefore);
});

test("competing HTTP withdrawals have one atomic winner and committed response loss replays its receipt", async (t) => {
  const f = await stage4Fixture(t);
  const material = await prepared(f);
  const versionId = material.receipt.materialVersionId;
  const batch = f.DB.batch;
  let responseLost = false;
  f.DB.batch = async (statements) => {
    const result = await batch(statements);
    if (!responseLost) {
      responseLost = true;
      throw new Error("SYNTHETIC_D1_COMMITTED_RESPONSE_LOST");
    }
    return result;
  };
  const inputs = [0, 1].map(() =>
    mutation({
      operationId: uuid(),
      materialVersionId: versionId,
      expectedRevision: null,
    }),
  );
  const responses = await Promise.all(
    inputs.map((input) =>
      f.call(ALICE, "/materials/withdraw", { method: "POST", input }),
    ),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal(responseLost, true);
  const winnerIndex = responses.findIndex((r) => r.status === 200);
  const winner = await json(responses[winnerIndex]);
  assert.deepEqual(
    await json(
      await f.call(ALICE, "/materials/withdraw", {
        method: "POST",
        input: inputs[winnerIndex],
      }),
    ),
    winner,
  );
  assert.equal(await count(f, "material_lifecycle"), 1);
  assert.equal(await count(f, "material_lifecycle_operations"), 1);
  assert.equal(
    (await lifecycle(f, ALICE, versionId)).revision,
    winner.material.revision,
  );
});

for (const race of ["exact-session", "receipt"])
  test(`same actual D1 batch rolls back withdrawal after last-moment ${race} revocation`, async (t) => {
    const f = await stage4Fixture(t);
    const material = await prepared(f);
    const versionId = material.receipt.materialVersionId;
    const spare = "v2." + "5".repeat(64);
    await f.run(
      "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
      await f.api.tokenHash(spare),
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
      else {
        const revokedAt = new Date().toISOString();
        await f.run(
          "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE receipt_id=?",
          revokedAt,
          revokedAt,
          material.receipt.uploadReceiptId,
        );
      }
      return batch(statements);
    };
    const response = await f.call(ALICE, "/materials/withdraw", {
      method: "POST",
      input: mutation({
        operationId: uuid(),
        materialVersionId: versionId,
        expectedRevision: null,
      }),
    });
    assert.equal(raced, true);
    const error = await json(response, race === "exact-session" ? 401 : 409);
    assert.equal(
      error.error.code,
      race === "exact-session" ? "AUTH_REQUIRED" : "REVISION_CONFLICT",
    );
    assert.equal(await count(f, "material_lifecycle"), 0);
    assert.equal(await count(f, "material_lifecycle_operations"), 0);
    const rows = await ownReceipts(f, versionId);
    assert.equal(rows[0].revoked_at === null, race === "exact-session");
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

test(
  "withdrawal during synthetic grading blocks late private grade, without resending on restore",
  { timeout: 45000 },
  async (t) => {
    let enter;
    let release;
    let reachedTransport = false;
    const entered = new Promise((resolve) => (enter = resolve));
    const pending = new Promise((resolve) => (release = resolve));
    t.after(() => release());
    const f = await stage4Fixture(t, {
      async transport(payload) {
        reachedTransport = true;
        enter();
        await pending;
        return {
          output: {
            schemaVersion: "unnc-private-grade-v1",
            items: payload.answers.map((answer) => ({
              answerId: answer.answerId,
              questionId: answer.questionId,
              verdict: "correct",
              errorKind: "none",
              feedback: "合成延迟评分。",
              nextPrompt: "重复合成来源中的标记。",
              sources: payload.source.questions.find(
                (q) => q.questionId === answer.questionId,
              ).sources,
            })),
          },
          usage: { inputTokens: 50, outputTokens: 50 },
        };
      },
    });
    const material = await prepared(f);
    const opened = (
      await json(
        await f.call(ALICE, "/learning/open", {
          method: "POST",
          input: mutation({ operationId: uuid(), source: material.source }),
        }),
      )
    ).receipt;
    const saved = (
      await json(
        await f.call(ALICE, "/learning/answer", {
          method: "POST",
          input: mutation({
            operationId: uuid(),
            sessionId: opened.sessionId,
            expectedRevision: opened.revision,
            questionId: material.source.questionIds[0],
            answer: "SYNTHETIC_SOURCE_ONLY",
          }),
        }),
      )
    ).receipt;
    const gradeInput = mutation({
      operationId: uuid(),
      sessionId: opened.sessionId,
      expectedRevision: saved.revision,
    });
    const grading = f.call(ALICE, "/learning/grade", {
      method: "POST",
      input: gradeInput,
    });
    await Promise.race([
      entered,
      grading.then(async (response) => {
        if (!reachedTransport)
          throw Error("No synthetic send: " + (await response.clone().text()));
      }),
    ]);
    const withdrawn = await change(
      f,
      ALICE,
      "withdraw",
      material.receipt.materialVersionId,
    );
    release();
    const late = await grading;
    assert.equal(late.status, 403, await late.clone().text());
    assert.equal((await late.json()).error.code, "SOURCE_UNAVAILABLE");
    const persisted = JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
        )
          .bind(ALICE, opened.sessionId)
          .first()
      ).payload,
    );
    assert.notEqual(persisted.job.state, "complete");
    assert.equal(persisted.answers[0].grade, null);
    assert.equal(await count(f, "private_learning_mastery"), 0);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) AS n FROM private_learning_operations WHERE route IN ('grade.validated','grade.complete')",
        ).first()
      ).n,
      0,
    );
    assert.equal(f.sendCount, 1);
    await change(
      f,
      ALICE,
      "restore",
      material.receipt.materialVersionId,
      withdrawn.receipt.material.revision,
    );
    const staleRetry = await json(
      await f.call(ALICE, "/learning/grade", {
        method: "POST",
        input: gradeInput,
      }),
      403,
    );
    assert.equal(staleRetry.error.code, "SOURCE_UNAVAILABLE");
    assert.equal(f.sendCount, 1);
    assert.equal(await count(f, "private_learning_mastery"), 0);
  },
);

test(
  "withdraw and restore before a delayed grade returns preserves old answers and fences ABA while a fresh session can grade",
  { timeout: 60000 },
  async (t) => {
    let enter;
    let release;
    let transportCalls = 0;
    const entered = new Promise((resolve) => (enter = resolve));
    const pending = new Promise((resolve) => (release = resolve));
    t.after(() => release());
    const f = await stage4Fixture(t, {
      async transport(payload) {
        transportCalls++;
        if (transportCalls === 1) {
          enter();
          await pending;
        }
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
      },
    });
    const material = await prepared(f);
    const openInput = () =>
      mutation({ operationId: uuid(), source: material.source });
    const old = (
      await json(
        await f.call(ALICE, "/learning/open", {
          method: "POST",
          input: openInput(),
        }),
      )
    ).receipt;
    const saveInput = (opened) =>
      mutation({
        operationId: uuid(),
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
        questionId: material.source.questionIds[0],
        answer: "SYNTHETIC_SOURCE_ONLY",
      });
    const saved = (
      await json(
        await f.call(ALICE, "/learning/answer", {
          method: "POST",
          input: saveInput(old),
        }),
      )
    ).receipt;
    const gradeInput = mutation({
      operationId: uuid(),
      sessionId: old.sessionId,
      expectedRevision: saved.revision,
    });
    const grading = f.call(ALICE, "/learning/grade", {
      method: "POST",
      input: gradeInput,
    });
    await Promise.race([
      entered,
      grading.then(async (response) => {
        if (transportCalls === 0)
          throw Error(
            "No synthetic ABA send: " + (await response.clone().text()),
          );
      }),
    ]);
    const before = (
      await json(
        await f.call(ALICE, "/learning/session?sessionId=" + old.sessionId),
      )
    ).session;
    assert.equal(before.job.state, "running");
    const originalReceipts = await ownReceipts(
      f,
      material.receipt.materialVersionId,
    );
    const withdrawn = await change(
      f,
      ALICE,
      "withdraw",
      material.receipt.materialVersionId,
    );
    const restored = await change(
      f,
      ALICE,
      "restore",
      material.receipt.materialVersionId,
      withdrawn.receipt.material.revision,
    );
    assert.equal(restored.receipt.material.state, "active");
    assert.notEqual(
      restored.receipt.material.revision,
      withdrawn.receipt.material.revision,
    );
    // The exact receipt bytes return to their original state; only the trusted
    // lifecycle epoch can distinguish the new qualification from the old one.
    assert.deepEqual(
      await ownReceipts(f, material.receipt.materialVersionId),
      originalReceipts,
    );
    release();
    const late = await json(await grading, 403);
    assert.equal(late.error.code, "SOURCE_UNAVAILABLE");
    const historical = (
      await json(
        await f.call(ALICE, "/learning/session?sessionId=" + old.sessionId),
      )
    ).session;
    assert.equal(historical.answers[0].text, "SYNTHETIC_SOURCE_ONLY");
    assert.equal(historical.answers[0].grade, null);
    assert.equal(historical.readOnly, true);
    assert.equal(historical.source.fingerprint, before.source.fingerprint);
    assert.notEqual(historical.job.state, "complete");
    assert.equal(await count(f, "private_learning_mastery"), 0);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) AS n FROM private_learning_operations WHERE session_id=? AND route IN ('grade.validated','grade.complete')",
        )
          .bind(old.sessionId)
          .first()
      ).n,
      0,
    );
    const retried = await json(
      await f.call(ALICE, "/learning/grade", {
        method: "POST",
        input: gradeInput,
      }),
      403,
    );
    assert.equal(retried.error.code, "SOURCE_UNAVAILABLE");
    assert.equal(f.sendCount, 1);
    const fresh = (
      await json(
        await f.call(ALICE, "/learning/open", {
          method: "POST",
          input: openInput(),
        }),
      )
    ).receipt;
    const freshSaved = (
      await json(
        await f.call(ALICE, "/learning/answer", {
          method: "POST",
          input: saveInput(fresh),
        }),
      )
    ).receipt;
    await json(
      await f.call(ALICE, "/learning/grade", {
        method: "POST",
        input: mutation({
          operationId: uuid(),
          sessionId: fresh.sessionId,
          expectedRevision: freshSaved.revision,
        }),
      }),
    );
    const current = (
      await json(
        await f.call(ALICE, "/learning/session?sessionId=" + fresh.sessionId),
      )
    ).session;
    assert.notEqual(current.source.fingerprint, before.source.fingerprint);
    assert.deepEqual(current.source.selection, before.source.selection);
    assert.equal(current.job.state, "complete");
    assert.equal(current.answers[0].grade.verdict, "correct");
    assert.equal(f.sendCount, 2);
    assert.equal(await count(f, "private_learning_mastery"), 0);
    const blockedArchive = await json(
      await f.call(ALICE, "/learning/archive", {
        method: "POST",
        input: mutation({
          operationId: uuid(),
          sessionId: old.sessionId,
          expectedRevision: historical.revision,
        }),
      }),
      409,
    );
    assert.equal(blockedArchive.error.code, "ARCHIVE_BLOCKED");
    const protectedSession = (
      await json(
        await f.call(ALICE, "/learning/session?sessionId=" + old.sessionId),
      )
    ).session;
    assert.deepEqual(
      protectedSession,
      historical,
      "an unresolved old job cannot be archived or discarded",
    );
    assert.equal(protectedSession.answers[0].text, "SYNTHETIC_SOURCE_ONLY");
    assert.equal(protectedSession.answers[0].grade, null);
    assert.equal(f.sendCount, 2);
  },
);

test("deactivation preserves historical contributor evidence without exposing it in another owner's personal library or replay", async (t) => {
  const f = await stage4Fixture(t);
  const contributor = await prepared(f),
    bob = await prepared(f, BOB);
  assert.notEqual(
    bob.receipt.materialVersionId,
    contributor.receipt.materialVersionId,
  );
  await f.run(
    "INSERT INTO material_contributors(version_id,account_id,receipt_id,committed_at,display_name) VALUES(?,?,?,?,?)",
    contributor.receipt.materialVersionId,
    ALICE,
    contributor.receipt.uploadReceiptId,
    contributor.receipt.savedAt,
    "Provestx",
  );
  const legacyBytes = JSON.stringify({
    ...bob.receipt,
    contributor: { accountId: ALICE, displayName: "Provestx" },
  });
  await f.run(
    "UPDATE material_intake_operations SET receipt=? WHERE actor_id=? AND route='/intake/confirm' AND operation_id=?",
    legacyBytes,
    BOB,
    bob.confirmation.operationId,
  );
  await f.api.deactivateSyntheticAccount(f.DB, ALICE, null);
  const library = await json(
    await f.call(BOB, "/materials/mine", {
      headers: { "X-Workbench-Material-Format": "personal-v1" },
    }),
  );
  assert.equal(library.materials.length, 1);
  assert.equal("contributor" in library.materials[0], false);
  const replay = await json(
    await f.call(BOB, "/intake/confirm", {
      method: "POST",
      input: bob.confirmation,
      headers: { "X-Workbench-Material-Format": "personal-v1" },
    }),
  );
  assert.equal("contributor" in replay, false);
  for (const output of [library, replay]) {
    assert.equal(JSON.stringify(output).includes(ALICE), false);
    assert.equal(JSON.stringify(output).includes("Provestx"), false);
  }
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT receipt FROM material_intake_operations WHERE actor_id=? AND route='/intake/confirm' AND operation_id=?",
      )
        .bind(BOB, bob.confirmation.operationId)
        .first()
    ).receipt,
    legacyBytes,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT display_name FROM material_contributors WHERE version_id=?",
      )
        .bind(contributor.receipt.materialVersionId)
        .first()
    ).display_name,
    "Provestx",
  );
  assert.equal(
    (
      await f.call(
        BOB,
        "/materials/original?originalId=" + contributor.original.originalId,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await f.call(
        BOB,
        "/materials/original?originalId=" + bob.original.originalId,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await f.call(
        BOB,
        "/materials/initial-questions?materialVersionId=" +
          bob.receipt.materialVersionId,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id=?",
      )
        .bind(ALICE)
        .first()
    ).n,
    0,
  );
  assert.equal(
    (
      await f.DB.prepare("SELECT COUNT(*) AS n FROM auth_users WHERE id=?")
        .bind(ALICE)
        .first()
    ).n,
    1,
  );
});

test("confirmation batch rejects its revoked exact native session and rolls back all formal material and task writes", async (t) => {
  const f = await stage4Fixture(t);
  const status = await f.upload();
  assert.equal(status.state, "awaiting_confirmation");
  const input = f.confirmation(status);
  assert.ok(input.tasks.length > 0);
  const snapshots = async () => ({
    workbench: (
      await f.DB.prepare(
        "SELECT id,payload FROM workbench_snapshot ORDER BY id",
      ).all()
    ).results,
    accounts: (
      await f.DB.prepare(
        "SELECT user_id,payload FROM user_workbench_snapshots ORDER BY user_id",
      ).all()
    ).results,
  });
  const before = await snapshots();
  const spare = "v2." + "6".repeat(64);
  await f.run(
    "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
    await f.api.tokenHash(spare),
    ALICE,
    Date.now(),
    Date.now(),
    Date.now() + 3600000,
  );
  const batch = f.DB.batch;
  let revoked = false;
  f.DB.batch = async (statements) => {
    assert.equal(revoked, false);
    revoked = true;
    await f.run(
      "DELETE FROM auth_sessions WHERE token_hash=?",
      await f.api.tokenHash(f.tokens.get(ALICE)),
    );
    return batch(statements);
  };
  const failure = await json(
    await f.call(ALICE, "/intake/confirm", { method: "POST", input }),
    503,
  );
  assert.equal(failure.error.code, "UNAVAILABLE");
  assert.equal(revoked, true);
  const intake = await f.DB.prepare(
    "SELECT state,revision,payload FROM material_intakes WHERE owner_id=? AND intake_id=?",
  )
    .bind(ALICE, status.intakeId)
    .first();
  assert.equal(intake.state, "awaiting_confirmation");
  assert.equal(intake.revision, status.revision);
  assert.equal(JSON.parse(intake.payload).status.receipt.committedAt, null);
  const receipt = await f.DB.prepare(
    "SELECT version_id,committed_at,payload FROM material_upload_receipts WHERE receipt_id=?",
  )
    .bind(status.receipt.receiptId)
    .first();
  assert.equal(receipt.version_id, null);
  assert.equal(receipt.committed_at, null);
  assert.equal(JSON.parse(receipt.payload).committedAt, null);
  for (const table of [
    "material_versions",
    "material_initial_questions",
    "material_contributors",
    "material_task_links",
    "account_task_content",
    "account_access_operations",
  ])
    assert.equal(await count(f, table), 0, table);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM material_intake_operations WHERE actor_id=? AND operation_id=?",
      )
        .bind(ALICE, input.operationId)
        .first()
    ).n,
    0,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM material_intake_artifacts WHERE intake_id=? AND state='formal'",
      )
        .bind(status.intakeId)
        .first()
    ).n,
    0,
  );
  assert.deepEqual(await snapshots(), before);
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

test("legacy owner cannot grant a deactivated target by hand-written UUID and target lookup hides it", async (t) => {
  const f = await stage4Fixture(t);
  const target = (
    await json(await f.call(f.ownerCookie, "/admins/target?username=destinyrr"))
  ).target;
  assert.equal(target.accountId, BOB);
  const input = mutation({
    operationId: uuid(),
    targetAccountId: BOB,
    expectedRevision: target.grantRevision,
    administrator: true,
  });
  await f.api.deactivateSyntheticAccount(f.DB, BOB, null);
  const me = await json(await f.call(f.ownerCookie, "/me"));
  assert.equal(me.kind, "legacy_admin");
  assert.equal(me.role, "platform_owner");
  assert.equal(
    (
      await json(
        await f.call(f.ownerCookie, "/admins/target?username=DESTINYRR"),
      )
    ).target,
    null,
  );
  const failure = await json(
    await f.call(f.ownerCookie, "/admins/assign", { method: "POST", input }),
    403,
  );
  assert.equal(failure.error.code, "FORBIDDEN");
  for (const table of ["account_grant_state", "account_capability_grants"])
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) AS n FROM " + table + " WHERE user_id=?",
        )
          .bind(BOB)
          .first()
      ).n,
      0,
      table,
    );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM legacy_owner_operations WHERE operation_id=?",
      )
        .bind(input.operationId)
        .first()
    ).n,
    0,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM legacy_owner_audit WHERE target_id=? AND phase='succeeded'",
      )
        .bind(BOB)
        .first()
    ).n,
    0,
  );
});

test("material lifecycle boundary rejects CSRF, owner and receipt injection, strict query and oversized body before persistent writes", async (t) => {
  const f = await stage4Fixture(t);
  const material = await prepared(f);
  const input = mutation({
    operationId: uuid(),
    materialVersionId: material.receipt.materialVersionId,
    expectedRevision: null,
  });
  for (const headers of [
    { "X-Workbench-CSRF": "wrong" },
    { Origin: "https://example.invalid" },
  ])
    assert.equal(
      (
        await f.call(ALICE, "/materials/withdraw", {
          method: "POST",
          input,
          headers,
        })
      ).status,
      403,
    );
  for (const field of [
    "ownerId",
    "username",
    "receiptIds",
    "retentionUntil",
    "permanentCleanup",
  ])
    assert.equal(
      (
        await f.call(ALICE, "/materials/withdraw", {
          method: "POST",
          input: {
            ...input,
            [field]:
              field === "receiptIds"
                ? [material.receipt.uploadReceiptId]
                : "admin",
          },
        })
      ).status,
      422,
    );
  assert.equal(
    (await f.call(ALICE, "/materials/trash?ownerId=" + BOB)).status,
    422,
  );
  assert.equal(
    (
      await f.call(
        ALICE,
        "/materials/lifecycle?materialVersionId=" +
          material.receipt.materialVersionId +
          "&ownerId=" +
          BOB,
      )
    ).status,
    422,
  );
  assert.equal(
    (
      await f.call(ALICE, "/materials/withdraw?ownerId=" + BOB, {
        method: "POST",
        input,
      })
    ).status,
    422,
  );
  const valid = await f.request(ALICE, "/materials/withdraw", {
    method: "POST",
    input,
  });
  const tooLong = new Request(valid.url, {
    method: "POST",
    headers: valid.headers,
    body: JSON.stringify({ ...input, padding: "x".repeat(64 * 1024) }),
  });
  assert.equal((await f.api.cloudRequest(tooLong, f.env)).status, 413);
  assert.equal(await count(f, "material_lifecycle"), 0);
  assert.equal(await count(f, "material_lifecycle_operations"), 0);
  assert.equal(
    (await ownReceipts(f, material.receipt.materialVersionId))[0].revoked_at,
    null,
  );
});

test("withdrawing an older personal version leaves a new upload independent; cancelling its exact intake rolls back late confirmation", async (t) => {
  const f = await stage4Fixture(t);
  const existing = await prepared(f),
    versionId = existing.receipt.materialVersionId;
  const pending = await f.upload();
  const batch = f.DB.batch;
  let withdrawal,
    intercepted = false;
  f.DB.batch = async (statements) => {
    f.DB.batch = batch;
    intercepted = true;
    withdrawal = await change(f, ALICE, "withdraw", versionId);
    return batch(statements);
  };
  const saved = await json(
    await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(pending),
    }),
  );
  assert.equal(intercepted, true);
  assert.notEqual(saved.materialVersionId, versionId);
  assert.equal((await lifecycle(f, ALICE, versionId)).state, "withdrawn");
  assert.equal(
    (await lifecycle(f, ALICE, saved.materialVersionId)).state,
    "active",
  );
  assert.equal(
    (await ownReceipts(f, versionId))[0].revoked_at,
    withdrawal.receipt.material.withdrawnAt,
  );
  assert.equal(
    (await ownReceipts(f, saved.materialVersionId))[0].revoked_at,
    null,
  );
  const next = await f.upload(),
    input = f.confirmation(next);
  const snapshot = async () =>
    Object.fromEntries(
      await Promise.all(
        [
          "account_task_content",
          "material_task_links",
          "account_access_operations",
          "material_versions",
          "material_initial_questions",
          "material_contributors",
          "workbench_snapshot",
          "user_workbench_snapshots",
        ].map(async (table) => [
          table,
          (
            await f.DB.prepare(
              "SELECT * FROM " + table + " ORDER BY rowid",
            ).all()
          ).results,
        ]),
      ),
    );
  const before = await snapshot();
  let cancelled;
  intercepted = false;
  f.DB.batch = async (statements) => {
    f.DB.batch = batch;
    intercepted = true;
    cancelled = await json(
      await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: mutation({
          operationId: uuid(),
          intakeId: next.intakeId,
          expectedRevision: next.revision,
        }),
      }),
    );
    return batch(statements);
  };
  const failure = await json(
    await f.call(ALICE, "/intake/confirm", { method: "POST", input }),
    409,
  );
  assert.equal(failure.error.code, "REVISION_CONFLICT");
  assert.equal(intercepted, true);
  const me = await json(await f.call(ALICE, "/me"));
  assert.equal(me.accountId, ALICE);
  assert.equal(me.kind, "account");
  const intake = await f.DB.prepare(
    "SELECT state,revision,payload FROM material_intakes WHERE intake_id=? AND owner_id=?",
  )
    .bind(next.intakeId, ALICE)
    .first();
  assert.equal(intake.state, "cancelled");
  assert.equal(intake.revision, cancelled.revision);
  assert.equal(JSON.parse(intake.payload).status.receipt.committedAt, null);
  const receipt = await f.DB.prepare(
    "SELECT version_id,committed_at,payload FROM material_upload_receipts WHERE receipt_id=?",
  )
    .bind(next.receipt.receiptId)
    .first();
  assert.equal(receipt.version_id, null);
  assert.equal(receipt.committed_at, null);
  assert.equal(JSON.parse(receipt.payload).committedAt, null);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM material_intake_artifacts WHERE intake_id=? AND state='formal'",
      )
        .bind(next.intakeId)
        .first()
    ).n,
    0,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM material_intake_operations WHERE actor_id=? AND operation_id=?",
      )
        .bind(ALICE, input.operationId)
        .first()
    ).n,
    0,
  );
  assert.deepEqual(await snapshot(), before);
  assert.equal(
    (await lifecycle(f, ALICE, versionId)).revision,
    withdrawal.receipt.material.revision,
  );
  assert.equal((await lifecycle(f, ALICE, versionId)).state, "withdrawn");
  assert.equal(
    (await ownReceipts(f, versionId)).filter((row) => row.revoked_at === null)
      .length,
    0,
  );
  assert.equal((await ownReceipts(f, versionId)).length, 1);
  assert.equal(
    (await ownReceipts(f, versionId))[0].revoked_at,
    withdrawal.receipt.material.withdrawnAt,
  );
  assert.equal(
    (await ownReceipts(f, saved.materialVersionId))[0].revoked_at,
    null,
  );
  assert.equal(
    (
      await f.call(
        ALICE,
        "/materials/original?originalId=" + next.receipt.originalId,
      )
    ).status,
    200,
  );
});
