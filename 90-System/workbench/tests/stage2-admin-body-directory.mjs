// Actual API and local SQLite/D1 only; synthetic accounts/files, no external AI.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
  OWNER,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { stage3Fixture } from "./fixtures/stage3-runtime-fixture.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";

async function fixture(t, options = {}) {
  const api = await stage2Api(t);
  return runtimeFixture(t, {
    api,
    ownerPreview: true,

    ...options,
  });
}
async function saved(f, actor, marker) {
  const status = await f.upload(actor, textPdf(), marker + ".pdf");
  assert.equal(status.state, "awaiting_confirmation", JSON.stringify(status));
  const response = await f.call(actor, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(status),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return status;
}
const directory = (accountId, cursor) =>
  "/admin/body-resources?accountId=" +
  accountId +
  (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: body authority selects exact native user and only same-reader-owned metadata; actual read remains audited`, async (t) => {
    const f = await fixture(t, { runtime });
    await saved(f, ALICE, "SYNTHETIC_ALICE_BODY");
    await saved(f, BOB, "SYNTHETIC_BOB_BODY");
    let storageReads = 0;
    const get = f.storage.get;
    f.storage.get = async (...args) => {
      storageReads++;
      return get(...args);
    };
    let directoryQueries = 0;
    const prepare = f.DB.prepare;
    f.DB.prepare = (sql) => {
      if (
        sql.includes("SELECT id FROM auth_users WHERE username=") ||
        sql.includes("SELECT * FROM (")
      )
        directoryQueries++;
      return prepare(sql);
    };
    for (const route of [
      "/admin/body-target?username=alice_demo",
      directory(ALICE),
    ])
      assert.equal((await f.call(BOB, route)).status, 403);
    assert.equal(directoryQueries, 0);
    await f.run(
      "INSERT INTO account_grant_state VALUES(?,'body-reader-1')",
      BOB,
    );
    for (const cap of ["business:manage", "business:body:read"])
      await f.run(
        "INSERT INTO account_capability_grants VALUES(?,?,'body-reader-1',NULL)",
        BOB,
        cap,
      );
    const targetResponse = await f.call(
      BOB,
      "/admin/body-target?username=aLiCe_DeMo",
    );
    assert.equal(targetResponse.status, 200);
    assert.deepEqual((await targetResponse.json()).target, {
      accountId: ALICE,
      username: "Alice_Demo",
    });
    assert.equal(
      (await f.call(BOB, "/admins/target?username=alice_demo")).status,
      403,
    );
    for (const name of ["alice", "missing_demo"])
      assert.equal(
        (
          await (
            await f.call(BOB, "/admin/body-target?username=" + name)
          ).json()
        ).target,
        null,
      );
    const response = await f.call(BOB, directory(ALICE));
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const { resources, nextCursor } = await response.json();
    assert.deepEqual(resources.map((r) => r.kind).sort(), [
      "material_original",
    ]);
    assert.equal(nextCursor, null);
    assert.equal(storageReads, 0);
    const serialized = JSON.stringify(resources);
    for (const forbidden of [
      "SYNTHETIC_BOB_BODY",
      "privateStorageKey",
      "cleanRef",
      "password_hash",
      "student_email",
      "SYNTHETIC_CLEAN_SELECTOR_ONLY",
    ])
      assert.equal(serialized.includes(forbidden), false);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_admin_audit WHERE action='body_read'",
        ).first()
      ).n,
      0,
    );
    const original = resources.find((r) => r.kind === "material_original");
    const input = {
      contractVersion: "unnc-stage2-v1",
      kind: original.kind,
      resourceId: original.resourceId,
      page: null,
      purpose: "support",
      expectedOwnerId: ALICE,
    };
    const read = await f.call(BOB, "/admin/body", { method: "POST", input });
    assert.equal(read.status, 200, await read.clone().text());
    assert.match(await read.text(), /SYNTHETIC_SOURCE_ONLY/);
    assert.ok(read.headers.get("X-Admin-Audit-Reference"));
    const before = storageReads;
    const mismatch = await f.call(BOB, "/admin/body", {
      method: "POST",
      input: { ...input, expectedOwnerId: BOB },
    });
    assert.equal(mismatch.status, 404, await mismatch.clone().text());
    assert.doesNotMatch(await mismatch.text(), /SYNTHETIC_SOURCE_ONLY/);
    assert.equal(storageReads, before);
    const phases = (
      await f.DB.prepare(
        "SELECT phase FROM account_admin_audit WHERE action='body_read' ORDER BY rowid",
      ).all()
    ).results.map((r) => r.phase);
    assert.deepEqual(phases, ["approved", "succeeded", "denied"]);
    const legacyInput = { ...input };
    delete legacyInput.expectedOwnerId;
    assert.equal(
      (await f.call(BOB, "/admin/body", { method: "POST", input: legacyInput }))
        .status,
      200,
    );
    const denied = await f.call(BOB, "/admin/body", {
      method: "POST",
      input,
      headers: { "X-Workbench-CSRF": "invalid" },
    });
    assert.equal(denied.status, 403);
  });

test("directory bounds pages/cursors to selected account and rejects ambiguous or extra input", async (t) => {
  const f = await fixture(t);
  await saved(f, ALICE, "SYNTHETIC_PAGINATION");
  const original = await f.DB.prepare(
    "SELECT * FROM material_originals WHERE owner_id=?",
  )
    .bind(ALICE)
    .first();
  for (let i = 0; i < 21; i++) {
    const id = crypto.randomUUID();
    const payload = JSON.parse(original.payload);
    payload.original.originalId = id;
    await f.run(
      "INSERT INTO material_originals VALUES(?,?,?,?,?)",
      id,
      ALICE,
      original.intake_id,
      original.revision,
      JSON.stringify(payload),
    );
  }
  const first = await (await f.call(OWNER, directory(ALICE))).json();
  assert.equal(first.resources.length, 20);
  assert.ok(first.nextCursor);
  const second = await (
    await f.call(OWNER, directory(ALICE, first.nextCursor))
  ).json();
  assert.equal(second.resources.length, 2);
  assert.equal(second.nextCursor, null);
  assert.equal(
    new Set(
      [...first.resources, ...second.resources].map(
        (r) => r.kind + ":" + r.resourceId + ":" + r.page,
      ),
    ).size,
    22,
  );
  for (const route of [
    directory(BOB, first.nextCursor),
    directory(ALICE, "bad-cursor"),
    directory(ALICE, ALICE + "|1:" + original.original_id + ":0001"),
    directory(ALICE) + "&kind=task_body",
    directory(ALICE) + "&accountId=" + BOB,
    "/admin/body-target?username=alice_demo&username=bob_demo",
    "/admin/body-target?username=%25",
  ])
    assert.equal((await f.call(OWNER, route)).status, 422, route);
  const disabled = await runtimeFixture(t, { enabled: false });
  assert.equal((await disabled.call(ALICE, directory(ALICE))).status, 503);
});

test("directory bounds concurrent reader checks and retains candidate order", async (t) => {
  let active = 0,
    maximum = 0,
    started = 0,
    release,
    fourStarted;
  const gate = new Promise((resolve) => (release = resolve));
  const ready = new Promise((resolve) => (fourStarted = resolve));
  const f = await fixture(t, {
    runtimeOptions: {
      materialBodyReader: {
        async describe(kind, resourceId, page) {
          active++;
          maximum = Math.max(maximum, active);
          if (++started === 4) fourStarted();
          await gate;
          active--;
          return { kind, resourceId, page, ownerId: ALICE, revision: "v1" };
        },
        async read() {
          throw new Error("directory must not read body");
        },
      },
    },
  });
  await saved(f, ALICE, "SYNTHETIC_PARALLEL_SELECTOR");
  const original = await f.DB.prepare(
    "SELECT * FROM material_originals WHERE owner_id=?",
  )
    .bind(ALICE)
    .first();
  for (let i = 0; i < 5; i++) {
    const id = crypto.randomUUID(),
      payload = JSON.parse(original.payload);
    payload.original.originalId = id;
    await f.run(
      "INSERT INTO material_originals VALUES(?,?,?,?,?)",
      id,
      ALICE,
      original.intake_id,
      original.revision,
      JSON.stringify(payload),
    );
  }
  const pending = f.call(OWNER, directory(ALICE));
  try {
    await Promise.race([
      ready,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("four reads did not start")),
          2000,
        ).unref(),
      ),
    ]);
  } finally {
    release();
  }
  const response = await pending;
  assert.equal(response.status, 200);
  const ids = (await response.json()).resources.map((item) => item.resourceId);
  assert.equal(ids.length, 6);
  assert.deepEqual(ids, [...ids].sort());
  assert.equal(maximum, 4);
});

test("catalog does not manufacture reader coverage or owner identity from SQL rows", async (t) => {
  let owner = BOB;
  let reads = 0;
  const f = await fixture(t, {
    runtimeOptions: {
      materialBodyReader: {
        async describe(kind, resourceId, page) {
          return owner
            ? {
                kind,
                resourceId,
                page,
                ownerId: owner,
                revision: "synthetic-1",
              }
            : null;
        },
        async read() {
          reads++;
          throw new Error("Body read forbidden in selector test");
        },
      },
    },
  });
  await saved(f, ALICE, "SYNTHETIC_NO_READER_MATCH");
  for (const value of [BOB, null]) {
    owner = value;
    const response = await f.call(OWNER, directory(ALICE));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).resources, []);
  }
  assert.equal(reads, 0);
});

test("late directory metadata is discarded after actor revocation, before disclosure", async (t) => {
  const f = await fixture(t);
  await saved(f, ALICE, "SYNTHETIC_LATE_SELECTOR");
  const prepare = f.DB.prepare;
  f.DB.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.startsWith("SELECT * FROM (")) return statement;
    return {
      bind(...values) {
        return {
          async all() {
            const result = await statement.bind(...values).all();
            await prepare("DELETE FROM platform_owner").run();
            return result;
          },
        };
      },
    };
  };
  const response = await f.call(OWNER, directory(ALICE));
  assert.equal(response.status, 403);
  assert.doesNotMatch(
    await response.text(),
    /SYNTHETIC_LATE_SELECTOR|material_original|resourceId/,
  );
});

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: configured native practice is selected by user without exposing answers or grades until audited read`, async (t) => {
    const f = await stage3Fixture(t, { runtime, ownerPreview: true });
    const opened = [];
    for (const actor of [ALICE, BOB]) {
      const status = await f.upload(actor);
      const confirmation = await f.call(actor, "/intake/confirm", {
        method: "POST",
        input: f.confirmation(status),
      });
      assert.equal(confirmation.status, 200);
      const receipt = await confirmation.json();
      const set = await (
        await f.call(
          actor,
          "/materials/initial-questions?materialVersionId=" +
            receipt.materialVersionId,
        )
      ).json();
      const response = await f.call(actor, "/learning/open", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          source: {
            materialVersionId: receipt.materialVersionId,
            setId: set.setId,
            setRevision: set.revision,
            questionIds: set.questions.map((q) => q.questionId),
          },
        },
      });
      assert.equal(response.status, 200, await response.clone().text());
      opened.push({ actor, set, receipt: (await response.json()).receipt });
    }
    const session = opened[0];
    const privateAnswer = "SYNTHETIC_PRIVATE_ANSWER_SELECTOR";
    const answered = await f.call(ALICE, "/learning/answer", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        sessionId: session.receipt.sessionId,
        expectedRevision: session.receipt.revision,
        questionId: session.set.questions[0].questionId,
        answer: privateAnswer,
      },
    });
    assert.equal(answered.status, 200, await answered.clone().text());
    const answerReceipt = (await answered.json()).receipt;
    const graded = await f.call(ALICE, "/learning/grade", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        sessionId: answerReceipt.sessionId,
        expectedRevision: answerReceipt.revision,
      },
    });
    assert.equal(graded.status, 200, await graded.clone().text());
    const sends = f.sendCount;
    let storageReads = 0;
    const get = f.storage.get;
    f.storage.get = async (...args) => {
      storageReads++;
      return get(...args);
    };
    const response = await f.call(OWNER, directory(ALICE));
    assert.equal(response.status, 200, await response.clone().text());
    const resources = (await response.json()).resources;
    const practice = resources.filter((r) => r.kind === "practice_body");
    assert.equal(practice.length, 1);
    assert.equal(practice[0].resourceId, answerReceipt.sessionId);
    assert.equal(practice[0].page, null);
    assert.equal(
      resources.some((r) => r.resourceId === opened[1].receipt.sessionId),
      false,
    );
    assert.equal(storageReads, 0);
    assert.equal(f.sendCount, sends);
    assert.doesNotMatch(
      JSON.stringify(resources),
      /SYNTHETIC_PRIVATE_ANSWER_SELECTOR|answers|feedback|fingerprint|cleanRef|privateStorageKey/,
    );
    const bodyInput = {
      contractVersion: "unnc-stage2-v1",
      kind: "practice_body",
      resourceId: practice[0].resourceId,
      page: null,
      purpose: "support",
      expectedOwnerId: ALICE,
    };
    const bodyResponse = await f.call(OWNER, "/admin/body", {
      method: "POST",
      input: bodyInput,
    });
    assert.equal(bodyResponse.status, 200, await bodyResponse.clone().text());
    const body = (await bodyResponse.json()).body;
    assert.equal(body.answers[0].text, privateAnswer);
    assert.ok(body.answers[0].grade.feedback);
    assert.ok(bodyResponse.headers.get("X-Admin-Audit-Reference"));
    const mismatch = await f.call(OWNER, "/admin/body", {
      method: "POST",
      input: { ...bodyInput, expectedOwnerId: BOB },
    });
    assert.equal(mismatch.status, 404);
    assert.doesNotMatch(
      await mismatch.text(),
      /SYNTHETIC_PRIVATE_ANSWER_SELECTOR/,
    );
  });
