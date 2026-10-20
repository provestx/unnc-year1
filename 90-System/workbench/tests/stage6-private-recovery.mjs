// Actual client + public handler + disposable SQLite/D1; synthetic rows only.
// No real model, production resource, or identity isolation audit is exercised.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { stage3Fixture, ALICE } from "./fixtures/stage3-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-private-recovery-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/learning/client.ts")],
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
});
const { createLearningClient, LearningMutationQueue, LearningClientError } =
  await import(pathToFileURL(path.join(temp, "client.mjs")));
const version = "unnc-stage2-v1";
const input = (value) => ({
  contractVersion: version,
  operationId: crypto.randomUUID(),
  ...value,
});
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const errorReply = (
  code = "REVISION_CONFLICT",
  status = 409,
  retryable = false,
) =>
  json(
    {
      contractVersion: version,
      error: { code, retryable, requestId: crypto.randomUUID() },
    },
    status,
  );
async function read(response) {
  const value = await response.json();
  assert.equal(response.status, 200, JSON.stringify(value));
  return value;
}
const rejects = (promise, code) =>
  assert.rejects(promise, (error) => error.code === code);
async function setup(t, runtime = "SQLite") {
  const f = await stage3Fixture(t, { runtime, modelMode: "disabled" });
  const upload = await f.upload(ALICE);
  const confirmed = await read(
    await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(upload),
    }),
  );
  const set = await read(
    await f.call(
      ALICE,
      "/materials/initial-questions?materialVersionId=" +
        confirmed.materialVersionId,
    ),
  );
  const source = {
    materialVersionId: confirmed.materialVersionId,
    setId: set.setId,
    setRevision: set.revision,
    questionIds: set.questions.map((q) => q.questionId),
  };
  const opened = (
    await read(
      await f.call(ALICE, "/learning/open", {
        method: "POST",
        input: input({ source }),
      }),
    )
  ).receipt;
  const requests = [];
  const controller = new AbortController();
  let intercept;
  const client = createLearningClient({
    accountId: ALICE,
    csrfToken: "synthetic-csrf",
    signal: controller.signal,
    async fetch(url, options) {
      const body =
        options.body === undefined ? undefined : JSON.parse(options.body);
      const request = { url, body };
      requests.push(request);
      const forward = () =>
        f.call(ALICE, url.slice("/api/local/v2".length), {
          method: options.method ?? "GET",
          input: body,
        });
      return intercept ? intercept(request, forward) : forward();
    },
  });
  const answer = (receipt, text) => ({
    sessionId: receipt.sessionId,
    expectedRevision: receipt.revision,
    questionId: source.questionIds[0],
    answer: text,
  });
  const count = async (operationId) =>
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
      )
        .bind(ALICE, operationId)
        .first()
    ).n;
  return {
    f,
    client,
    requests,
    opened,
    answer,
    count,
    controller,
    intercept(value) {
      intercept = value;
    },
  };
}
async function conflict(f) {
  const competing = (
    await read(
      await f.f.call(ALICE, "/learning/answer", {
        method: "POST",
        input: input(f.answer(f.opened, "SYNTHETIC_TAB_B")),
      }),
    )
  ).receipt;
  const queue = new LearningMutationQueue(f.client);
  const draft = f.answer(f.opened, "SYNTHETIC_UNSAVED_TAB_A");
  await rejects(queue.perform("answer", draft), "REVISION_CONFLICT");
  return { queue, draft, competing };
}
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: stale answer refreshes trusted revision before a single new save`, async (t) => {
    const f = await setup(t, runtime);
    const { queue, draft, competing } = await conflict(f);
    const rejected = f.requests.at(-1).body;
    assert.equal(await f.count(rejected.operationId), 0);
    assert.equal(queue.hasPending, true);
    assert.equal(queue.hasConflict, true);
    await rejects(queue.retry(), "CONFLICT_REQUIRES_REFRESH");
    assert.equal(
      f.requests.length,
      1,
      "conflict retry cannot POST the old revision",
    );
    assert.throws(
      () => queue.perform("answer", draft),
      (error) => error.code === "PENDING_OPERATION",
    );
    const current = await queue.recoverConflict();
    assert.equal(current.revision, competing.revision);
    assert.deepEqual(
      current.answers.map((a) => a.text),
      ["SYNTHETIC_TAB_B"],
    );
    assert.equal(draft.answer, "SYNTHETIC_UNSAVED_TAB_A");
    assert.equal(queue.hasPending, false);
    assert.equal(queue.hasConflict, false);
    const saved = await queue.perform("answer", {
      ...draft,
      expectedRevision: current.revision,
    });
    const accepted = f.requests.filter((r) => r.body).at(-1).body;
    assert.notEqual(accepted.operationId, rejected.operationId);
    assert.equal(accepted.expectedRevision, competing.revision);
    assert.equal(await f.count(accepted.operationId), 1);
    assert.equal(await f.count(rejected.operationId), 0);
    assert.deepEqual(
      saved.session.answers.map((a) => a.text),
      ["SYNTHETIC_TAB_B", draft.answer],
    );
    assert.equal(f.f.sendCount, 0);
    console.log(
      "PRIVATE_RECOVERY_RESULT " +
        JSON.stringify({
          runtime,
          rejectedOperations: 0,
          newOperations: 1,
          answers: 2,
          modelSends: f.f.sendCount,
        }),
    );
  });
}
test("failed or invalid conflict reads retain the draft operation and retry GET only", async (t) => {
  const f = await setup(t);
  const { queue } = await conflict(f);
  f.intercept(async () => {
    throw Error("Synthetic offline read");
  });
  await assert.rejects(queue.recoverConflict());
  assert.equal(queue.hasConflict, true);
  f.intercept(async (_r, forward) => {
    const value = await read(await forward());
    value.session.unreviewed = true;
    return json(value);
  });
  await rejects(queue.recoverConflict(), "INVALID_RESPONSE");
  assert.equal(queue.hasPending, true);
  f.intercept(async (_r, forward) => {
    const value = await read(await forward());
    const replaced = "synthetic-replacement-question";
    value.session.source.selection.questionIds = [replaced];
    value.session.source.questions[0].questionId = replaced;
    value.session.answers.forEach((answer) => {
      answer.questionId = replaced;
    });
    return json(value);
  });
  await rejects(queue.recoverConflict(), "INVALID_RESPONSE");
  assert.equal(
    queue.hasConflict,
    true,
    "a draft must remain bound to its original question",
  );
  f.intercept(null);
  await queue.recoverConflict();
  assert.equal(f.requests.filter((r) => r.body).length, 1);
  assert.equal(f.requests.filter((r) => !r.body).length, 4);
});
test("receipt followed by readback 409 retains the original operation and writes once", async (t) => {
  const f = await setup(t);
  const queue = new LearningMutationQueue(f.client);
  let blockRead = true;
  f.intercept((r, forward) =>
    !r.body && blockRead ? errorReply() : forward(),
  );
  await rejects(
    queue.perform("answer", f.answer(f.opened, "SYNTHETIC_SAVED")),
    "REVISION_CONFLICT",
  );
  assert.equal(queue.hasPending, true);
  assert.equal(queue.hasConflict, false);
  const original = f.requests[0].body;
  assert.equal(await f.count(original.operationId), 1);
  blockRead = false;
  const result = await queue.retry();
  assert.deepEqual(
    f.requests.filter((r) => r.body).map((r) => r.body),
    [original],
  );
  assert.equal(await f.count(original.operationId), 1);
  assert.equal(result.session.answers.length, 1);
  assert.equal(queue.hasPending, false);
});
test("a previously validated receipt cannot become an uncommitted conflict on replay", async (t) => {
  const f = await setup(t);
  const queue = new LearningMutationQueue(f.client);
  f.intercept((r, forward) => {
    if (!r.body) throw Error("Synthetic lost readback");
    return forward();
  });
  await assert.rejects(
    queue.perform("answer", f.answer(f.opened, "SYNTHETIC_SAVED")),
  );
  f.intercept(() => errorReply());
  await rejects(queue.retry(), "REVISION_CONFLICT");
  assert.equal(queue.hasConflict, false);
  assert.equal(queue.hasPending, true);
  f.intercept(null);
  const result = await queue.retry();
  const bodies = f.requests.filter((r) => r.body).map((r) => r.body);
  assert.deepEqual(
    bodies,
    [bodies[0]],
    "a validated receipt only retries GET readback",
  );
  assert.equal(await f.count(bodies[0].operationId), 1);
  assert.equal(result.session.answers.length, 1);
});
test("only a validated nonretryable answer/archive mutation revision 409 enables recovery", async (t) => {
  const f = await setup(t);
  for (const [name, reply, code] of [
    [
      "malformed envelope",
      () => json({ error: { code: "REVISION_CONFLICT" } }, 409),
      "INVALID_RESPONSE",
    ],
    [
      "wrong HTTP status",
      () => errorReply("REVISION_CONFLICT", 500),
      "REVISION_CONFLICT",
    ],
    [
      "retryable",
      () => errorReply("REVISION_CONFLICT", 409, true),
      "REVISION_CONFLICT",
    ],
    ["uncertain grade", () => errorReply("GRADE_UNCERTAIN"), "GRADE_UNCERTAIN"],
    [
      "idempotency",
      () => errorReply("IDEMPOTENCY_CONFLICT"),
      "IDEMPOTENCY_CONFLICT",
    ],
    [
      "plain network error with conflict code",
      () => {
        throw Object.assign(Error("Network"), { code: "REVISION_CONFLICT" });
      },
      "REVISION_CONFLICT",
    ],
    [
      "client exception with response-like fields",
      () => {
        throw new LearningClientError("REVISION_CONFLICT", 409, false);
      },
      "REVISION_CONFLICT",
    ],
  ]) {
    const start = f.requests.length;
    f.intercept(reply);
    const queue = new LearningMutationQueue(f.client);
    await rejects(queue.perform("answer", f.answer(f.opened, name)), code);
    assert.equal(queue.hasConflict, false, name);
    assert.equal(queue.hasPending, true, name);
    await rejects(queue.retry(), code);
    assert.deepEqual(f.requests[start].body, f.requests[start + 1].body, name);
  }
  for (const route of ["grade", "archive"]) {
    f.intercept(() => errorReply());
    const queue = new LearningMutationQueue(f.client);
    await rejects(
      queue.perform(route, {
        sessionId: f.opened.sessionId,
        expectedRevision: f.opened.revision,
      }),
      "REVISION_CONFLICT",
    );
    assert.equal(
      queue.hasConflict,
      route === "archive",
      "archive conflict is GET-recoverable; ordinary grade delivery stays pending",
    );
    if (route === "archive") {
      const readsStart = f.requests.length;
      f.intercept(null);
      await queue.recoverConflict();
      assert.equal(
        f.requests.slice(readsStart).every((request) => !request.body),
        true,
      );
    }
  }
});
test("one conflict read is in flight; abort rejects a late reply without unlocking", async (t) => {
  const f = await setup(t);
  const { queue } = await conflict(f);
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  f.intercept(async (_r, forward) => {
    await waiting;
    return forward();
  });
  const recovery = queue.recoverConflict();
  await rejects(queue.recoverConflict(), "PENDING_OPERATION");
  await rejects(queue.retry(), "PENDING_OPERATION");
  assert.throws(
    () => queue.perform("answer", f.answer(f.opened, "changed")),
    (error) => error.code === "PENDING_OPERATION",
  );
  f.controller.abort();
  release();
  await rejects(recovery, "ABORTED");
  assert.equal(queue.hasConflict, true);
  assert.equal(f.requests.length, 2);
});
