// Targeted defect reproductions against fixed 4670e1d candidate.
// Real HTTP handler, client and SQLite; synthetic rows/source only, model disabled.
// Passing these tests proves the reported failure, not successful recovery.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  stage3Fixture,
  ALICE,
} from "../../../tests/fixtures/stage3-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../../..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-flow-learning-audit-"),
);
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
const { createLearningClient, LearningMutationQueue } = await import(
  pathToFileURL(path.join(temp, "client.mjs"))
);
const version = "unnc-stage2-v1";
const input = (body) => ({
  contractVersion: version,
  operationId: crypto.randomUUID(),
  ...body,
});
async function json(response) {
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return JSON.parse(body);
}
async function setup(t) {
  const f = await stage3Fixture(t, {
    runtime: "SQLite",
    modelMode: "disabled",
  });
  const upload = await f.upload(ALICE);
  const confirmed = await json(
    await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(upload),
    }),
  );
  const set = await json(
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
  const opened = await json(
    await f.call(ALICE, "/learning/open", {
      method: "POST",
      input: input({ source }),
    }),
  );
  const requests = [];
  const client = createLearningClient({
    accountId: ALICE,
    csrfToken: "synthetic-client-token",
    signal: new AbortController().signal,
    async fetch(url, options) {
      const body =
        options.body === undefined ? undefined : JSON.parse(options.body);
      requests.push({ route: url, body });
      return f.call(ALICE, url.slice("/api/local/v2".length), {
        method: options.method ?? "GET",
        input: body,
      });
    },
  });
  return { f, source, opened: opened.receipt, client, requests };
}
const answer = (receipt, questionId, text) => ({
  sessionId: receipt.sessionId,
  expectedRevision: receipt.revision,
  questionId,
  answer: text,
});
const rejects = (promise, code) =>
  assert.rejects(promise, (error) => error.code === code);

test("repro: a proved uncommitted stale answer permanently retains the old revision", async (t) => {
  const { f, opened, source, client, requests } = await setup(t);
  const competing = await json(
    await f.call(ALICE, "/learning/answer", {
      method: "POST",
      input: input(answer(opened, source.questionIds[0], "SYNTHETIC_TAB_B")),
    }),
  );
  const queue = new LearningMutationQueue(client);
  const original = answer(
    opened,
    source.questionIds[0],
    "SYNTHETIC_UNSAVED_TAB_A",
  );
  await rejects(queue.perform("answer", original), "REVISION_CONFLICT");
  const body = requests.at(-1).body;
  const count = await f.DB.prepare(
    "SELECT count(*) n FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
  )
    .bind(ALICE, body.operationId)
    .first();
  assert.equal(count.n, 0, "the conflicted operation provably did not commit");
  for (let index = 0; index < 2; index++)
    await rejects(queue.retry(), "REVISION_CONFLICT");
  assert.equal(queue.hasPending, true);
  assert.ok(
    requests.every(
      (request) => JSON.stringify(request.body) === JSON.stringify(body),
    ),
  );
  assert.throws(
    () =>
      queue.perform("answer", {
        ...original,
        expectedRevision: competing.receipt.revision,
      }),
    (error) => error.code === "PENDING_OPERATION",
  );
  const current = await client.session(opened.sessionId);
  assert.equal(current.revision, competing.receipt.revision);
  assert.deepEqual(
    current.answers.map((value) => value.text),
    ["SYNTHETIC_TAB_B"],
  );
  assert.equal(f.sendCount, 0);
  console.log(
    "FLOW_LEARNING_STALE_REPRO " +
      JSON.stringify({
        httpBoundary: "real handler + client + local SQLite",
        persistedConflictedOperation: count.n,
        repeatedConflictRequests: requests.filter((request) => request.body)
          .length,
        queuePending: queue.hasPending,
        currentReadAvailable: true,
        preservesInputInMemory: true,
      }),
  );
});

test("repro: 44 permitted 8000-character Chinese answers exceed the client session ceiling", async (t) => {
  const { f, opened, source, client, requests } = await setup(t);
  const queue = new LearningMutationQueue(client);
  const text = "合".repeat(8000);
  let current = opened;
  for (let index = 0; index < 43; index++) {
    const saved = await queue.perform(
      "answer",
      answer(current, source.questionIds[0], text),
    );
    current = saved.session;
    assert.equal(queue.hasPending, false);
  }
  await rejects(
    queue.perform("answer", answer(current, source.questionIds[0], text)),
    "INVALID_RESPONSE",
  );
  assert.equal(queue.hasPending, true);
  const lastBody = requests.filter((request) => request.body).at(-1).body;
  const beforeRetry = await f.DB.prepare(
    "SELECT count(*) n FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
  )
    .bind(ALICE, lastBody.operationId)
    .first();
  assert.equal(
    beforeRetry.n,
    1,
    "the 44th save committed before failed client readback",
  );
  const response = await f.call(
    ALICE,
    "/learning/session?sessionId=" + opened.sessionId,
  );
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.text());
  const persisted = JSON.parse(bytes.toString());
  assert.equal(persisted.session.answers.length, 44);
  assert.ok(bytes.length > 1024 * 1024);
  await rejects(queue.retry(), "INVALID_RESPONSE");
  await rejects(client.session(opened.sessionId), "INVALID_RESPONSE");
  assert.equal(queue.hasPending, true);
  const afterRetry = await f.DB.prepare(
    "SELECT count(*) n FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
  )
    .bind(ALICE, lastBody.operationId)
    .first();
  assert.equal(afterRetry.n, 1);
  assert.equal(f.sendCount, 0);
  console.log(
    "FLOW_LEARNING_SIZE_REPRO " +
      JSON.stringify({
        permittedAnswers: persisted.session.answers.length,
        charactersPerAnswer: text.length,
        lastRequestBytes: Buffer.byteLength(JSON.stringify(lastBody)),
        responseBytes: bytes.length,
        clientResponseLimitBytes: 1024 * 1024,
        persistedLastOperation: afterRetry.n,
        queuePending: queue.hasPending,
        replayDuplicates: 0,
        modelSends: f.sendCount,
      }),
  );
});
