// Actual authenticated routes and transaction writes with synthetic sources.
import test from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { syntheticProvider } from "./fixtures/stage2-dataset.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { COURSE } from "./fixtures/stage2-dataset.mjs";

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: retained undetermined task deadline can save alongside material without inventing a date`, async (t) => {
    const api = await stage2Api(t, {
      additionalExports:
        'export {createIntakeClient,IntakeSession} from "./lib/intake/client.ts"; export {readOwnTaskDetail} from "./cloud/task-details.ts";',
    });
    let modelCalls = 0;
    const f = await runtimeFixture(t, {
      api,
      runtime,
      provider: {
        ...syntheticProvider,
        async classify(input) {
          modelCalls++;
          const draft = await syntheticProvider.classify(input);
          draft.tasks[0].deadline = {
            basis: "needs_confirmation",
            value: null,
          };
          return draft;
        },
      },
    });
    const ready = await f.upload();
    assert.equal(ready.draft.value.tasks.length, 1);
    const input = f.confirmation(ready);
    let loseReply = false;
    const posts = [];
    const client = api.createIntakeClient({
      accountId: ALICE,
      csrfToken: await api.tokenHash("csrf:" + f.tokens.get(ALICE)),
      async fetch(url, init = {}) {
        const options =
          init.method === "POST"
            ? { method: "POST", input: JSON.parse(init.body) }
            : {};
        const request = await f.request(ALICE, url, options);
        for (const [name, value] of new Headers(init.headers))
          request.headers.set(name, value);
        const result = await api.cloudRequest(request, f.env);
        if (url.endsWith("/confirm")) {
          posts.push(options.input);
          if (loseReply && result.ok) {
            loseReply = false;
            throw new Error("SYNTHETIC_RESPONSE_LOSS");
          }
        }
        return result;
      },
    });
    const session = new api.IntakeSession(client, {
      courses: [COURSE],
      accountId: ALICE,
      newOperationId: () => input.operationId,
    });
    session.applyStatus(ready);
    const receipt = await session.confirm();
    assert.equal(receipt.taskIds.length, 1);
    const result = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
      headers: { "X-Workbench-Material-Format": "personal-v1" },
    });
    assert.equal(result.status, 200, await result.clone().text());
    assert.deepEqual(await result.json(), receipt);
    const linked = await f.DB.prepare(
      "SELECT evidence_json FROM material_task_links WHERE owner_id=? AND task_id=?",
    )
      .bind(ALICE, receipt.taskIds[0])
      .first();
    assert.deepEqual(JSON.parse(linked.evidence_json).deadline, {
      basis: "needs_confirmation",
      value: null,
    });
    const stored = await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id=?",
    )
      .bind("site-tasks:" + ALICE)
      .first();
    const saved = JSON.parse(stored.payload).tasks.find(
      (task) => task.id === receipt.taskIds[0],
    );
    assert.equal(saved.due, null);
    const detail = await api.readOwnTaskDetail(f.DB, ALICE, saved, null);
    assert.equal(detail.source.state, "ready");
    assert.equal(detail.source.materials.length, 1);
    assert.equal(
      detail.source.materials[0].materialVersionId,
      receipt.materialVersionId,
    );
    const uploadReceipt = await f.DB.prepare(
      "SELECT original_id FROM material_upload_receipts WHERE owner_id=? AND version_id=? AND revoked_at IS NULL",
    )
      .bind(ALICE, receipt.materialVersionId)
      .first();
    assert.equal(
      detail.source.materials[0].originalId,
      uploadReceipt.original_id,
    );
    assert.deepEqual(detail.source.materials[0].pages, [
      ...new Set(input.tasks[0].evidence.map((source) => source.page)),
    ]);
    assert.equal(
      posts.length,
      1,
      "unresolved deadline reaches the real authenticated POST",
    );

    // Explicitly choosing no deadline or deselecting tasks remains valid too.
    for (const mode of ["none", "empty"]) {
      const sameSource = await f.upload();
      const selection = f.confirmation(sameSource);
      if (mode === "empty") selection.tasks = [];
      else selection.tasks[0].deadline = { basis: "none", value: null };
      const response = await f.call(ALICE, "/intake/confirm", {
        method: "POST",
        input: selection,
      });
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(
        (await response.json()).taskIds.length,
        mode === "empty" ? 0 : 1,
      );
    }

    // A lost response replays exactly the same task-bearing confirmation.
    const lostReady = await f.upload();
    const lostInput = f.confirmation(lostReady);
    const lostSession = new api.IntakeSession(client, {
      courses: [COURSE],
      accountId: ALICE,
      newOperationId: () => lostInput.operationId,
    });
    lostSession.applyStatus(lostReady);
    const callsBeforeLoss = modelCalls;
    const originals = [...f.objects.entries()].map(([key, bytes]) => [
      key,
      Array.from(bytes),
    ]);
    loseReply = true;
    await assert.rejects(
      lostSession.confirm(),
      (error) => error.code === "NETWORK_ERROR",
    );
    assert.equal(
      lostSession.pendingConfirmation.operationId,
      lostInput.operationId,
    );
    const replayed = await lostSession.confirm();
    assert.equal(replayed.taskIds.length, 1);
    assert.deepEqual(posts.at(-1), posts.at(-2));
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_task_links WHERE owner_id=? AND task_id=?",
        )
          .bind(ALICE, replayed.taskIds[0])
          .first()
      ).n,
      1,
    );
    assert.equal(modelCalls, callsBeforeLoss);
    assert.deepEqual(
      [...f.objects.entries()].map(([key, bytes]) => [key, Array.from(bytes)]),
      originals,
    );

    // A failed task write must roll back material, receipt, task and linkage.
    const retryReady = await f.upload();
    const retryInput = f.confirmation(retryReady);
    const retrySession = new api.IntakeSession(client, {
      courses: [COURSE],
      accountId: ALICE,
      newOperationId: () => retryInput.operationId,
    });
    retrySession.applyStatus(retryReady);
    const beforeTasks = (
      await f.DB.prepare("SELECT count(*) n FROM account_task_content").first()
    ).n;
    const beforeVersions = (
      await f.DB.prepare("SELECT count(*) n FROM material_versions").first()
    ).n;
    await f.run(
      "CREATE TRIGGER synthetic_todo_failure BEFORE INSERT ON material_task_links BEGIN SELECT RAISE(ABORT,'SYNTHETIC_TASK_FAILURE'); END",
    );
    await assert.rejects(retrySession.confirm());
    assert.equal(
      retrySession.pendingConfirmation.operationId,
      retryInput.operationId,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      beforeTasks,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      beforeVersions,
    );
    const unsaved = await (
      await f.call(ALICE, "/intake/status?intakeId=" + retryReady.intakeId)
    ).json();
    assert.equal(unsaved.state, "awaiting_confirmation");
    assert.equal(
      unsaved.draft.value.tasks[0].deadline.basis,
      "needs_confirmation",
    );
    assert.equal(unsaved.receipt.materialVersionId, null);
    await f.run("DROP TRIGGER synthetic_todo_failure");
    const retried = await retrySession.confirm();
    assert.equal(retried.operationId, retryInput.operationId);
    assert.equal(retried.taskIds.length, 1);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      beforeTasks + 1,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      beforeVersions + 1,
    );

    // A foreign account cannot confirm a retained task/material selection.
    const foreign = await f.upload();
    assert.equal(
      (
        await f.call(BOB, "/intake/confirm", {
          method: "POST",
          input: f.confirmation(foreign),
        })
      ).status,
      404,
    );
    const stale = f.confirmation(foreign);
    stale.expectedRevision = "stale-revision";
    assert.equal(
      (await f.call(ALICE, "/intake/confirm", { method: "POST", input: stale }))
        .status,
      409,
    );
  });
}
