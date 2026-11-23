// Local synthetic client checks; no production requests or model calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-foreground-client-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/intake/client.ts")],
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { ForegroundIntakeChain, createIntakeClient, IntakeClientError } =
  await import(pathToFileURL(path.join(temp, "client.mjs")));
const id = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const account = id(1),
  intake = id(2),
  parseOperation = id(3),
  modelOperation = id(4);
const version = "unnc-stage2-v1";
const receipt = {
  receiptId: id(5),
  intakeId: intake,
  accountId: account,
  serverSha256: "a".repeat(64),
  byteLength: 32,
  originalId: id(6),
  verifiedAt: "2026-10-17T01:00:00.000Z",
  materialVersionId: null,
  committedAt: null,
};
const staged = () => ({
  contractVersion: version,
  intakeId: intake,
  revision: "staged-1",
  state: "staged",
  attempt: 0,
  receipt: null,
  draft: null,
  failure: null,
  retentionUntil: "2099-10-24T01:00:00.000Z",
});
const queued = () => ({
  ...staged(),
  revision: "parsed-2",
  state: "awaiting_confirmation",
  attempt: 1,
  receipt: structuredClone(receipt),
  modelJob: {
    operationId: modelOperation,
    state: "queued",
    revision: "parsed-2",
    attempt: 1,
  },
});
const complete = () => ({
  ...queued(),
  revision: "complete-4",
  attempt: 2,
  modelJob: {
    operationId: modelOperation,
    state: "complete",
    revision: "complete-4",
    attempt: 2,
  },
  draft: {
    revision: "draft-1",
    value: {
      schemaVersion: version,
      classification: {
        courseId: null,
        academicYear: null,
        term: null,
        officialWeek: null,
        materialType: "other",
        title: "Synthetic source",
        confidence: "low",
        evidence: [],
      },
      tasks: [],
      warnings: [],
    },
  },
});
const chain = (initial = staged(), prior = null) =>
  new ForegroundIntakeChain(initial, account, prior, () => parseOperation);

test("text parse progress continues only on server-ready revisions", () => {
  let n = 0;
  const flow = new ForegroundIntakeChain(staged(), account, null, () =>
    id(++n + 2),
  );
  assert.ok(flow.take(staged()));
  const running = {
    ...staged(),
    state: "parsing",
    attempt: 1,
    revision: "text-1",
    parseProgress: { parsedPages: 8, totalPages: 24, ready: false },
  };
  assert.equal(flow.take(running), null);
  const ready = {
    ...running,
    revision: "text-2",
    parseProgress: { parsedPages: 8, totalPages: 24, ready: true },
  };
  assert.equal(flow.take(ready).expectedRevision, "text-2");
  assert.equal(flow.take(ready), null);
});

test("manual PDF preparation advances only on server-ready revisions", () => {
  let n = 0;
  const flow = new ForegroundIntakeChain(staged(), account, null, () =>
    id(++n + 2),
  );
  assert.ok(flow.take(staged()));
  const running = {
    ...staged(),
    state: "parsing",
    attempt: 1,
    revision: "pdf-1",
    manualPdfPreparation: { ready: false },
  };
  assert.equal(flow.take(running), null);
  const ready = {
    ...running,
    revision: "pdf-2",
    manualPdfPreparation: { ready: true },
  };
  assert.equal(flow.take(ready).expectedRevision, "pdf-2");
  assert.equal(flow.take(ready), null);
  const next = { ...ready, revision: "pdf-3" };
  assert.equal(flow.take(next).expectedRevision, "pdf-3");
  assert.equal(flow.take({ ...next, state: "cancelled" }), null);
});

test("this page's upload drives exactly one parse and one server-identified model request", () => {
  const flow = chain();
  assert.deepEqual(flow.take(staged()), {
    contractVersion: version,
    operationId: parseOperation,
    intakeId: intake,
    expectedRevision: "staged-1",
  });
  for (let n = 0; n < 4; n++) assert.equal(flow.take(staged()), null);
  const input = flow.take(queued());
  assert.deepEqual(input, {
    contractVersion: version,
    operationId: modelOperation,
    intakeId: intake,
    expectedRevision: "parsed-2",
  });
  for (let n = 0; n < 4; n++) assert.equal(flow.take(queued()), null);
  assert.equal(flow.take(complete()), null);
  assert.equal(flow.complete, true);
  assert.equal(flow.pending, null);
});

test("resume's idle validating attempt is not incremented by the client", () => {
  const initial = {
    ...staged(),
    state: "validating",
    attempt: 5,
    revision: "resumed",
  };
  const flow = chain(initial, receipt);
  assert.equal(flow.take(initial).expectedRevision, "resumed");
  const ready = queued();
  ready.attempt = ready.modelJob.attempt = 5;
  ready.receipt.receiptId = id(7); // Reparse verifies the same original again.
  assert.equal(flow.take(ready).operationId, modelOperation);
});

test("lost parse response can advance from a matching GET, but never repeats the parse", () => {
  const flow = chain();
  const first = flow.take(staged());
  assert.equal(
    flow.take({
      ...staged(),
      state: "parsing",
      revision: "parsing",
      attempt: 1,
    }),
    null,
  );
  assert.deepEqual(flow.pending, first);
  assert.equal(flow.take(queued()).operationId, modelOperation);
  assert.equal(flow.take(queued()), null);
});

test("lost model response only reads running then exact completed work", () => {
  const flow = chain();
  flow.take(staged());
  const pending = flow.take(queued());
  const running = complete();
  running.draft = null;
  running.modelJob.state = "running";
  assert.equal(flow.take(running), null);
  assert.deepEqual(flow.pending, pending);
  const copy = flow.pending;
  copy.operationId = id(9);
  assert.deepEqual(flow.pending, pending);
  flow.observe(complete());
  assert.equal(flow.pending, null);
  assert.equal(flow.complete, true);
});

test("HTTP 503 lost receipts recover by GET without repeating either sent phase", () => {
  const flow = chain();
  const parse = flow.take(staged());
  flow.reject(new IntakeClientError("UNAVAILABLE", true, 503));
  assert.equal(flow.take(staged()), null);
  assert.deepEqual(flow.pending, parse);
  const model = flow.take(queued());
  assert.equal(model.operationId, modelOperation);
  flow.reject(new IntakeClientError("UNAVAILABLE", true, 503));
  assert.equal(flow.take(queued()), null);
  assert.deepEqual(flow.pending, model);
  assert.equal(flow.take(complete()), null);
  assert.equal(flow.complete, true);
  assert.equal(flow.pending, null);
});

test("definite authentication, permissions, revision and input rejection stop the chain", () => {
  for (const [status, code] of [
    [401, "AUTH_REQUIRED"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "REVISION_CONFLICT"],
    [422, "INVALID_INPUT"],
  ]) {
    const flow = chain();
    const pending = flow.take(staged());
    flow.reject(new IntakeClientError(code, false, status));
    assert.equal(flow.take(queued()), null);
    assert.deepEqual(flow.pending, pending);
  }
});

test("unknown never resends, refunds or unlocks even after a later apparent completion", () => {
  const flow = chain();
  flow.take(staged());
  const pending = flow.take(queued());
  const unknown = complete();
  unknown.draft = null;
  unknown.modelJob.state = "unknown";
  unknown.failure = { code: "UNAVAILABLE", retryable: false };
  assert.equal(flow.take(unknown), null);
  assert.equal(flow.take(complete()), null);
  assert.deepEqual(flow.pending, pending);
  assert.equal(flow.complete, false);
});

test("HTTP rejection or cancellation stops automatic progress without dropping the frozen input", () => {
  for (const mode of ["rejected", "cancelled"]) {
    const flow = chain();
    const pending = flow.take(staged());
    if (mode === "rejected") flow.stop();
    else flow.observe({ ...staged(), state: "cancelled" });
    assert.equal(flow.take(queued()), null);
    assert.deepEqual(flow.pending, pending);
  }
});

test("old running/unknown/failed and recall-question work cannot start this chain", () => {
  for (const state of ["running", "unknown", "failed"]) {
    const old = queued();
    old.modelJob.state = state;
    const flow = chain(old);
    assert.equal(flow.take(old), null);
  }
  const flow = chain();
  flow.take(staged());
  const wrong = queued();
  wrong.modelJob.intent = "recall_questions";
  assert.throws(() => flow.take(wrong), IntakeClientError);
  assert.equal(flow.take(queued()), null);
});

test("queued work must match parse attempt, revision, source ownership and previous original", () => {
  for (const change of [
    (s) => s.modelJob.attempt++,
    (s) => (s.modelJob.revision = "other"),
    (s) => (s.receipt.accountId = id(9)),
    (s) => (s.receipt.intakeId = id(9)),
    (s) => (s.receipt.serverSha256 = "b".repeat(64)),
    (s) => (s.receipt.originalId = id(9)),
  ]) {
    const flow = chain(staged(), receipt);
    flow.take(staged());
    const wrong = queued();
    change(wrong);
    assert.throws(() => flow.take(wrong), IntakeClientError);
    assert.ok(flow.pending);
  }
});

test("GET completion must match frozen job, attempt, receipt and original bytes", () => {
  for (const change of [
    (s) => (s.modelJob.operationId = id(9)),
    (s) => s.modelJob.attempt++,
    (s) => s.attempt++,
    (s) => (s.receipt.receiptId = id(9)),
    (s) => (s.receipt.serverSha256 = "b".repeat(64)),
    (s) => s.receipt.byteLength++,
    (s) => (s.receipt.originalId = id(9)),
    (s) => (s.draft = null),
  ]) {
    const flow = chain();
    flow.take(staged());
    const pending = flow.take(queued());
    const wrong = complete();
    change(wrong);
    assert.throws(() => flow.take(wrong), IntakeClientError);
    assert.deepEqual(flow.pending, pending);
    assert.equal(flow.complete, false);
  }
});

test("only draft has a 150-second transport deadline, with existing private fetch options", async () => {
  const original = AbortSignal.timeout;
  const deadlines = [],
    calls = [];
  AbortSignal.timeout = (ms) => {
    deadlines.push(ms);
    return new AbortController().signal;
  };
  try {
    const api = createIntakeClient({
      accountId: account,
      csrfToken: "synthetic-csrf",
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(staged()), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    const input = {
      contractVersion: version,
      operationId: parseOperation,
      intakeId: intake,
      expectedRevision: "staged-1",
    };
    const png = new File(["synthetic"], "page.png", { type: "image/png" });
    await api.upload({
      operationId: parseOperation,
      file: new File(["synthetic"], "synthetic.png", { type: "image/png" }),
    });
    await api.publishLarge(parseOperation);
    await api.stageVisualContinuation({
      operationId: parseOperation,
      intakeId: intake,
      expectedRevision: parseOperation,
      firstPage: 9,
      images: [png],
    });
    await api.resumeVisual(input);
    await api.status(intake);
    await api.cancel(input);
    await api.resume(input);
    await api.draft(input);
    assert.deepEqual(
      deadlines,
      [120000, 120000, 120000, 120000, 30000, 30000, 30000, 150000],
    );
    assert.equal(
      calls.filter((row) => String(row.url).endsWith("/intake/upload")).length,
      1,
    );
    assert.equal(
      calls.filter((row) => String(row.url).endsWith("/intake/large-publish"))
        .length,
      1,
    );
    assert.equal(
      calls.filter((row) => String(row.url).endsWith("/intake/visual-batch"))
        .length,
      1,
    );
    assert.equal(
      calls.filter((row) => String(row.url).endsWith("/intake/visual-resume"))
        .length,
      1,
    );
    for (const { init } of calls) {
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      if (init.method === "POST")
        assert.equal(init.headers.get("X-Workbench-CSRF"), "synthetic-csrf");
    }
  } finally {
    AbortSignal.timeout = original;
  }
});

test("external abort, lost reply, same-op retry and cancel concurrency keep one operation", async () => {
  const png = new File(["synthetic"], "synthetic.png", { type: "image/png" });
  const seen = [];
  let gate;
  const api = createIntakeClient({
    accountId: account,
    csrfToken: "synthetic-csrf",
    fetch: async (url, init) => {
      const op =
        typeof init.body?.get === "function"
          ? init.body.get("operationId")
          : JSON.parse(init.body).operationId;
      if (init.signal?.aborted) {
        seen.push({ url: String(url), op, kind: "aborted" });
        throw Error("aborted");
      }
      seen.push({ url: String(url), op, kind: "live" });
      if (seen.filter((row) => row.kind === "live").length === 1)
        throw Error("SYNTHETIC_LOST_RESPONSE");
      if (seen.filter((row) => row.kind === "live").length === 2) {
        await new Promise((resolve) => (gate = resolve));
        if (init.signal?.aborted) throw Error("aborted");
      }
      return new Response(JSON.stringify(staged()), {
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () =>
      api.upload({
        operationId: parseOperation,
        file: png,
        signal: aborted.signal,
      }),
    (error) => error.code === "NETWORK_ERROR",
  );
  await assert.rejects(
    () => api.upload({ operationId: parseOperation, file: png }),
    (error) => error.code === "NETWORK_ERROR",
  );
  const cancel = new AbortController();
  const pending = api.upload({
    operationId: parseOperation,
    file: png,
    signal: cancel.signal,
  });
  cancel.abort();
  gate();
  await assert.rejects(pending, (error) => error.code === "NETWORK_ERROR");
  await api.upload({ operationId: parseOperation, file: png });
  await api.publishLarge(parseOperation);
  assert.deepEqual(
    seen.map((row) => row.op),
    Array(seen.length).fill(parseOperation),
  );
  assert.equal(
    seen.filter((row) => row.url.endsWith("/intake/upload")).length >= 3,
    true,
  );
});
