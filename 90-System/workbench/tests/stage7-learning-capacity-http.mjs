// Actual HTTP/client + disposable SQLite/D1, static source, model disabled.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { stage3Fixture, ALICE } from "./fixtures/stage3-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-stage7-learning-capacity-"),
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
const contractVersion = "unnc-stage2-v1";
const sessionResponseLimitBytes = 10 * 1024 * 1024;

async function json(response) {
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return JSON.parse(body);
}

async function setup(t, runtime) {
  const f = await stage3Fixture(t, { runtime, modelMode: "disabled" });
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
  assert.equal(set.provenance, "existing_verified");
  const source = {
    materialVersionId: confirmed.materialVersionId,
    setId: set.setId,
    setRevision: set.revision,
    questionIds: set.questions.map((question) => question.questionId),
  };
  const opened = await json(
    await f.call(ALICE, "/learning/open", {
      method: "POST",
      input: {
        contractVersion,
        operationId: crypto.randomUUID(),
        source,
      },
    }),
  );
  assert.equal(opened.contractVersion, contractVersion);
  return { f, source, opened: opened.receipt };
}

const answerText = (index) =>
  String.fromCharCode(0x4e00 + index) + "界".repeat(7999);

async function operationCount(f, sessionId, operationId) {
  const row = await f.DB.prepare(
    "SELECT COUNT(*) AS n FROM private_learning_operations WHERE owner_id=? AND route='save' AND session_id=? AND operation_id=?",
  )
    .bind(ALICE, sessionId, operationId)
    .first();
  return row.n;
}

for (const runtime of ["SQLite", "D1"]) {
  test(
    `${runtime}: 44 full CJK answers refresh intact and a committed 45th reply loss replays once`,
    { timeout: 300000 },
    async (t) => {
      const { f, source, opened } = await setup(t, runtime);
      const mutations = [];
      const lostResponse = new Error("SYNTHETIC_COMMITTED_RESPONSE_LOST");
      let dropNextAnswerResponse = false;
      let committedReceipt;
      const fetch = async (url, options) => {
        const body =
          options.body === undefined ? undefined : JSON.parse(options.body);
        const isAnswer =
          url === "/api/local/v2/learning/answer" && options.method === "POST";
        if (isAnswer) mutations.push(structuredClone(body));
        const response = await f.call(
          ALICE,
          url.slice("/api/local/v2".length),
          { method: options.method ?? "GET", input: body },
        );
        if (isAnswer && dropNextAnswerResponse) {
          dropNextAnswerResponse = false;
          const envelope = await json(response);
          assert.equal(envelope.contractVersion, contractVersion);
          committedReceipt = envelope.receipt;
          throw lostResponse;
        }
        return response;
      };
      const freshClient = () =>
        createLearningClient({
          accountId: ALICE,
          csrfToken: "synthetic-client-token",
          signal: new AbortController().signal,
          fetch,
        });
      const client = freshClient();
      const queue = new LearningMutationQueue(client);
      let session = await client.session(opened.sessionId);
      const texts = Array.from({ length: 45 }, (_, index) => answerText(index));
      for (let index = 0; index < 44; index++) {
        assert.equal(texts[index].length, 8000);
        const saved = await queue.perform("answer", {
          sessionId: session.sessionId,
          expectedRevision: session.revision,
          questionId: source.questionIds[0],
          answer: texts[index],
        });
        assert.equal(saved.receipt.status, "saved");
        assert.equal(saved.session.revision, saved.receipt.revision);
        assert.equal(saved.session.answers.length, index + 1);
        assert.equal(queue.hasPending, false);
        session = saved.session;
      }
      assert.equal(mutations.length, 44);
      assert.deepEqual(
        session.answers.map((answer) => answer.text),
        texts.slice(0, 44),
      );

      const fullResponse = await f.call(
        ALICE,
        "/learning/session?sessionId=" + session.sessionId,
      );
      assert.equal(fullResponse.status, 200);
      assert.match(fullResponse.headers.get("Cache-Control"), /private/);
      assert.match(fullResponse.headers.get("Cache-Control"), /no-store/);
      assert.match(fullResponse.headers.get("Vary"), /Cookie/i);
      const fullBytes = new Uint8Array(await fullResponse.arrayBuffer());
      assert.ok(fullBytes.byteLength > 1024 * 1024);
      assert.ok(fullBytes.byteLength < sessionResponseLimitBytes);
      const fullEnvelope = JSON.parse(new TextDecoder().decode(fullBytes));
      assert.equal(fullEnvelope.contractVersion, contractVersion);
      assert.deepEqual(fullEnvelope.session, session);
      const refreshed = await freshClient().session(session.sessionId);
      assert.deepEqual(refreshed, session);
      assert.equal(refreshed.ownerId, ALICE);
      assert.equal(refreshed.answers.length, 44);

      dropNextAnswerResponse = true;
      await assert.rejects(
        queue.perform("answer", {
          sessionId: refreshed.sessionId,
          expectedRevision: refreshed.revision,
          questionId: source.questionIds[0],
          answer: texts[44],
        }),
        (error) => error === lostResponse,
      );
      assert.equal(dropNextAnswerResponse, false);
      assert.equal(queue.hasPending, true);
      assert.equal(mutations.length, 45);
      const lostRequest = mutations[44];
      assert.equal(committedReceipt.operationId, lostRequest.operationId);
      assert.equal(committedReceipt.status, "saved");
      assert.equal(
        await operationCount(f, session.sessionId, lostRequest.operationId),
        1,
      );
      const row = await f.DB.prepare(
        "SELECT revision,payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
      )
        .bind(ALICE, session.sessionId)
        .first();
      const committed = JSON.parse(row.payload);
      assert.equal(row.revision, committedReceipt.revision);
      assert.equal(committed.revision, committedReceipt.revision);
      assert.equal(committed.answers.length, 45);
      assert.deepEqual(committed.answers.slice(0, 44), refreshed.answers);
      assert.deepEqual(
        committed.answers.map((answer) => answer.text),
        texts,
      );
      assert.equal(
        new Set(committed.answers.map((answer) => answer.answerId)).size,
        45,
      );

      const replayed = await queue.retry();
      assert.equal(mutations.length, 46);
      assert.deepEqual(mutations[45], lostRequest);
      assert.deepEqual(replayed.receipt, committedReceipt);
      assert.deepEqual(replayed.session, committed);
      assert.equal(queue.hasPending, false);
      assert.equal(
        await operationCount(f, session.sessionId, lostRequest.operationId),
        1,
      );
      const saves = await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM private_learning_operations WHERE owner_id=? AND route='save' AND session_id=?",
      )
        .bind(ALICE, session.sessionId)
        .first();
      assert.equal(saves.n, 45);
      assert.deepEqual(
        await freshClient().session(session.sessionId),
        committed,
      );
      assert.equal(f.sendCount, 0);
      t.diagnostic(
        JSON.stringify({
          runtime,
          answers: 45,
          fullSessionBytesAfter44: fullBytes.byteLength,
          answerRequests: mutations.length,
          committedSaveOperations: saves.n,
          queuePending: queue.hasPending,
          modelSends: f.sendCount,
        }),
      );
    },
  );
}
